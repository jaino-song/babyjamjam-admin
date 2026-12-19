import { act, renderHook, waitFor } from "@testing-library/react";
import { InfiniteQueryObserver, keepPreviousData, QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { onlineManager } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useLayoutEffect } from "react";

import { useDeleteClient as useFeatureDelete, useUpdateClient as useFeatureUpdate } from "@/features/clients/hooks/use-clients";
import { api } from "@/lib/api/client";
import { resetAuthorityState } from "@/lib/auth/authority-state";

import { clientMutationKeys } from "../dashboard-due-keys";
import { dashboardQueryKeys, useDashboardDue, type DashboardDue } from "../useDashboardStats";
import { useDeleteClient, useUpdateClient } from "../useClients";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), delete: jest.fn(), patch: jest.fn() } }));

const get = jest.mocked(api.get);
const summary = {
  asOf: "2026-06-10",
  windowBusinessDays: 3,
  stats: {
    activeClients: 31,
    contractsNotSent: 4,
    contractsPendingSignature: 2,
    upcomingThisMonth: 8,
    upcomingNextMonth: 5,
  },
  counts: { starting: 2, ending: 1, total: 3 },
};

const row1 = { id: 1, name: "첫 고객", due: { group: "starting", date: "2026-06-12", businessDaysLeft: 2 } as const };
const row2 = { id: 2, name: "둘째 고객", due: { group: "starting", date: "2026-06-10", businessDaysLeft: 0 } as const };
const row3 = { id: 3, name: "셋째 고객", due: { group: "ending", date: "2026-06-11", businessDaysLeft: 1 } as const };
const clientWithType = { ...row2, type: "standard" };

let day = summary.asOf;
const useFixtureDue = () => useDashboardDue(day);

beforeEach(() => {
  day = summary.asOf;
  get.mockReset();
  pendingDelete.mockReset();
  pendingPatch.mockReset();
});

afterEach(() => jest.restoreAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type FixtureRow = Pick<DashboardDue["data"][number], "id" | "name" | "due">
  & Partial<Pick<DashboardDue["data"][number], "type">>;
const serverDue: Pick<DashboardDue, "asOf" | "stats" | "counts"> & { rows: FixtureRow[] } = {
  asOf: summary.asOf, stats: summary.stats, counts: summary.counts, rows: [row1, clientWithType, row3],
};
const dueKey = dashboardQueryKeys.due(50, summary.asOf);
const pendingDelete = jest.mocked(api.delete);
const pendingPatch = jest.mocked(api.patch);
type Displayed = InfiniteData<DashboardDue> | undefined;

function asPage(data: typeof serverDue) {
  return {
    data: {
      windowBusinessDays: 3,
      page: 1,
      limit: 50,
      totalPages: 1,
      asOf: data.asOf,
      stats: data.stats,
      counts: data.counts,
      data: data.rows,
      total: data.counts.total,
    },
  };
}

function asInfinite(data: typeof serverDue): InfiniteData<DashboardDue> {
  return { pages: [asPage(data).data as DashboardDue], pageParams: [1] };
}

const serverPages = asInfinite(serverDue);

const infiniteOptions = {
  queryFn: async ({ pageParam }: { pageParam: number }) => {
    const { data } = await api.get<DashboardDue>("/dashboard/due", { params: { page: pageParam, limit: 50 } });
    return data;
  },
  initialPageParam: 1,
  getNextPageParam: (page: DashboardDue) => page.page < page.totalPages ? page.page + 1 : undefined,
};

function createDashboardQueryClient(structuralSharing = true) {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, structuralSharing }, mutations: { retry: false } },
  });
}

function dashboardWrapper(queryClient: QueryClient) {
  return function DashboardWrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function mountDashboard(wrapper: ReturnType<typeof dashboardWrapper>, onDisplay?: (value: Displayed) => void) {
  return renderHook(() => {
    const due = useFixtureDue();
    useLayoutEffect(() => {
      onDisplay?.(due.data);
    });
    return due;
  }, { wrapper });
}

function dashboardFixture(onDisplay?: (value: Displayed) => void, seed = true, queryClient = createDashboardQueryClient()) {
  if (seed) queryClient.setQueryData(dueKey, serverPages);
  const wrapper = dashboardWrapper(queryClient);
  const dashboard = mountDashboard(wrapper, onDisplay);
  return { queryClient, result: dashboard.result, rerender: dashboard.rerender, wrapper };
}

function deferGet() {
  const request = deferred<ReturnType<typeof asPage>>();
  get.mockReturnValueOnce(request.promise);
  return request;
}

function deferDelete() {
  const request = deferred<{ data: undefined }>();
  pendingDelete.mockReturnValueOnce(request.promise);
  return request;
}

function deferPatch() {
  const request = deferred<{ data: { id: number } }>();
  pendingPatch.mockReturnValueOnce(request.promise);
  return request;
}

function expectClientTwoHidden(data: Displayed) {
  expect(data?.pages[0].data.map((row) => row.id)).toEqual([1, 3]);
  expect(data?.pages[0].counts).toEqual({ starting: 1, ending: 1, total: 2 });
}

describe("dashboard projection of pending client mutations", () => {
  it("hides a pending deletion through an existing refetch without cancelling or writing the cache", async () => {
    const { queryClient, result, wrapper, rerender } = dashboardFixture();
    const { result: mutation } = renderHook(useDeleteClient, { wrapper });
    const refresh = deferGet();
    act(() => { void result.current.refetch(); });
    expect(get).toHaveBeenCalledTimes(1);
    const request = deferDelete();

    act(() => mutation.current.mutate(2));
    await waitFor(() => expect(pendingDelete).toHaveBeenCalledWith("/clients/2"));
    expect(get).toHaveBeenCalledTimes(1);
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    const projected = result.current.data;
    rerender();
    expect(result.current.data).toBe(projected);

    const fetched = { ...serverDue, stats: { ...serverDue.stats, activeClients: 42 } };
    act(() => refresh.resolve(asPage(fetched)));
    await waitFor(() => expect(result.current.data?.pages[0].stats.activeClients).toBe(42));
    expect(queryClient.getQueryData(dueKey)).toEqual(asInfinite(fetched));
    expectClientTwoHidden(result.current.data);
    expect(mutation.current.isPending).toBe(true);

    get.mockResolvedValueOnce(asPage({ ...fetched, rows: [row1, row3], counts: { starting: 1, ending: 1, total: 2 } }));
    act(() => request.resolve({ data: undefined }));
    await waitFor(() => expect(mutation.current.isSuccess).toBe(true));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
  });

  it.each([
    { label: "name", dto: { name: "Edited name" } },
    { label: "type", dto: { type: "premium" } },
    { label: "null type", dto: { type: null } },
  ])("displays the pending $label edit without changing the cached row or other fields", async ({ dto }) => {
    const { queryClient, result, wrapper } = dashboardFixture();
    const { result: mutation } = renderHook(useUpdateClient, { wrapper });
    const request = deferPatch();

    act(() => mutation.current.mutate({ id: 2, dto }));
    const expected = { ...clientWithType, ...dto };
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toEqual(expected));
    if (dto.type === null) expect(result.current.data?.pages[0].data[1]?.type).toBeNull();
    expect(result.current.data?.pages[0].data[1]?.due).toBe(clientWithType.due);
    expect(result.current.data?.pages[0].counts).toBe(serverDue.counts);
    expect(result.current.data?.pages[0].stats).toBe(serverDue.stats);
    expect(result.current.data?.pages[0].data[0]).toBe(row1);
    expect(result.current.data?.pages[0].data[2]).toBe(row3);
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    expect(mutation.current.isPending).toBe(true);

    get.mockResolvedValueOnce(asPage({ ...serverDue, rows: [row1, expected, row3] }));
    act(() => request.resolve({ data: { id: 2 } }));
    await waitFor(() => expect(mutation.current.isSuccess).toBe(true));
  });

  it("keeps the displayed and cached references identical during a date-only edit", async () => {
    const { queryClient, result, wrapper } = dashboardFixture();
    const { result: mutation } = renderHook(useUpdateClient, { wrapper });
    const request = deferPatch();
    const dto = { startDate: "2026-06-15" };

    act(() => mutation.current.mutate({ id: 2, dto }));
    await waitFor(() => expect(mutation.current.isPending).toBe(true));
    expect(pendingPatch).toHaveBeenCalledWith("/clients/2", dto);
    expect(result.current.data).toBe(queryClient.getQueryData(dueKey));
    expect(result.current.data).toBe(serverPages);

    get.mockResolvedValueOnce(asPage(serverDue));
    act(() => request.resolve({ data: { id: 2 } }));
    await waitFor(() => expect(mutation.current.isSuccess).toBe(true));
  });

  it("keeps the projection reference when a pending delete gains context or a date-only edit starts", async () => {
    const { queryClient, result, wrapper, rerender } = dashboardFixture();
    const { result: mutation } = renderHook(() => ({ remove: useDeleteClient(), edit: useUpdateClient() }), { wrapper });
    const clientListCancellation = deferred<void>();
    jest.spyOn(queryClient, "cancelQueries").mockReturnValueOnce(clientListCancellation.promise);
    const removal = deferDelete();
    const edit = deferPatch();

    act(() => mutation.current.remove.mutate(2));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(pendingDelete).not.toHaveBeenCalled();
    const projected = result.current.data;

    act(() => clientListCancellation.resolve());
    await waitFor(() => expect(pendingDelete).toHaveBeenCalledWith("/clients/2"));
    rerender();
    expect(result.current.data).toBe(projected);

    act(() => mutation.current.edit.mutate({ id: 2, dto: { startDate: "2026-06-15" } }));
    await waitFor(() => expect(mutation.current.edit.isPending).toBe(true));
    rerender();
    expect(result.current.data).toBe(projected);

    act(() => edit.reject(new Error("PATCH failed")));
    await waitFor(() => expect(mutation.current.edit.isError).toBe(true));
    get.mockResolvedValueOnce(asPage(serverDue));
    act(() => removal.reject(new Error("DELETE failed")));
    await waitFor(() => expect(mutation.current.remove.isError).toBe(true));
  });

  it("keeps the projection reference when a failed name edit leaves the mutation cache", async () => {
    const onDisplay = jest.fn();
    const { queryClient, result, wrapper } = dashboardFixture(onDisplay);
    const editor = renderHook(useUpdateClient, { wrapper });
    const remover = renderHook(useDeleteClient, { wrapper });
    const edit = deferPatch();
    const removal = deferDelete();

    act(() => editor.result.current.mutate({ id: 1, dto: { name: "Edited name" } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[0]?.name).toBe("Edited name"));
    act(() => edit.reject(new Error("PATCH failed")));
    await waitFor(() => expect(result.current.data).toBe(serverPages));
    const mutationCache = queryClient.getMutationCache();
    const failed = mutationCache.find({ status: "error" });
    if (!failed) throw new Error("Expected the failed name edit in the mutation cache");
    editor.unmount();

    act(() => remover.result.current.mutate(2));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    const projected = result.current.data;
    onDisplay.mockClear();

    act(() => mutationCache.remove(failed));
    await waitFor(() => expect(onDisplay).toHaveBeenCalled());
    expect(result.current.data).toBe(projected);
    expectClientTwoHidden(result.current.data);
    expect(remover.result.current.isPending).toBe(true);

    get.mockResolvedValueOnce(asPage(serverDue));
    act(() => removal.reject(new Error("DELETE failed")));
    await waitFor(() => expect(remover.result.current.isError).toBe(true));
  });

  it("projects overlapping edits in creation order and keeps fields omitted by the later edit", async () => {
    const { result, wrapper } = dashboardFixture();
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();

    act(() => first.result.current.mutate({ id: 2, dto: { name: "First edit", type: null } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toMatchObject({ name: "First edit", type: null }));
    act(() => second.result.current.mutate({ id: 2, dto: { name: "Second edit" } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toMatchObject({ name: "Second edit", type: null }));

    act(() => requestB.reject(new Error("second PATCH failed")));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toMatchObject({ name: "First edit", type: null }));
    act(() => requestA.reject(new Error("first PATCH failed")));
    await waitFor(() => expect(result.current.data).toBe(serverPages));
  });

  it.each(["delete", "edit"] as const)("keeps a pending %s projected over realtime dashboard invalidation", async (kind) => {
    const { queryClient, result, wrapper } = dashboardFixture();
    const { result: mutation } = renderHook(() => ({ remove: useDeleteClient(), edit: useUpdateClient() }), { wrapper });
    const request = kind === "delete" ? deferDelete() : deferPatch();
    const editedName = "Edited name";
    act(() => {
      if (kind === "delete") mutation.current.remove.mutate(2);
      else mutation.current.edit.mutate({ id: 2, dto: { name: editedName } });
    });
    await waitFor(() => expect(kind === "delete" ? pendingDelete : pendingPatch).toHaveBeenCalledTimes(1));

    const refresh = deferGet();
    const changedOtherClient = { ...row1, name: "Changed by realtime" };
    const fetched = { ...serverDue, rows: [changedOtherClient, clientWithType, row3] };
    await act(async () => {
      const invalidation = queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      expect(get).toHaveBeenCalledTimes(1);
      refresh.resolve(asPage(fetched));
      await invalidation;
    });

    await waitFor(() => expect(result.current.data?.pages[0].data[0]?.name).toBe(changedOtherClient.name));
    expect(queryClient.getQueryData(dueKey)).toEqual(asInfinite(fetched));
    if (kind === "delete") {
      expectClientTwoHidden(result.current.data);
      expect(mutation.current.remove.isPending).toBe(true);
    } else {
      expect(result.current.data?.pages[0].data[1]?.name).toBe(editedName);
      expect(result.current.data?.pages[0].counts).toEqual(fetched.counts);
      expect(mutation.current.edit.isPending).toBe(true);
    }

    get.mockResolvedValueOnce(asPage(fetched));
    act(() => request.reject(new Error("stop pending request")));
    await waitFor(() => expect(mutation.current[kind === "delete" ? "remove" : "edit"].isError).toBe(true));
  });

  it("brings back only the failed deletion after its hook unmounts and another deletion starts", async () => {
    const { result, wrapper } = dashboardFixture();
    const first = renderHook(useDeleteClient, { wrapper });
    const requestA = deferDelete();
    act(() => first.result.current.mutate(1));
    await waitFor(() => expect(result.current.data?.pages[0].data.map((row) => row.id)).toEqual([2, 3]));
    first.unmount();

    const second = renderHook(useDeleteClient, { wrapper });
    const requestB = deferDelete();
    act(() => second.result.current.mutate(2));
    await waitFor(() => expect(result.current.data?.pages[0].data.map((row) => row.id)).toEqual([3]));
    expect(result.current.data?.pages[0].counts).toEqual({ starting: 0, ending: 1, total: 1 });

    get.mockResolvedValueOnce(asPage(serverDue));
    act(() => requestA.reject(new Error("first DELETE failed")));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(second.result.current.isPending).toBe(true);

    get.mockResolvedValueOnce(asPage({ ...serverDue, rows: [row1, row3], counts: { starting: 1, ending: 1, total: 2 } }));
    act(() => requestB.resolve({ data: undefined }));
    await waitFor(() => expect(second.result.current.isSuccess).toBe(true));
    expectClientTwoHidden(result.current.data);
  });

  it("shows server rows and counts again on delete failure, invalidating without restoring the dashboard cache", async () => {
    const { queryClient, result, wrapper } = dashboardFixture();
    const setData = jest.spyOn(queryClient, "setQueryData");
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const { result: mutation } = renderHook(useDeleteClient, { wrapper });
    const request = deferDelete();

    act(() => mutation.current.mutate(2));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    const refresh = deferGet();
    act(() => request.reject(new Error("DELETE failed")));

    await waitFor(() => expect(result.current.data).toBe(serverPages));
    expect(mutation.current.isError).toBe(true);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "overview"] });
    expect(queryClient.getQueryState(dueKey)?.isInvalidated).toBe(true);
    expect(setData).not.toHaveBeenCalled();

    act(() => refresh.resolve(asPage(serverDue)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
  });

  it("shows the old name and type again on edit failure", async () => {
    const { queryClient, result, wrapper } = dashboardFixture();
    const setData = jest.spyOn(queryClient, "setQueryData");
    const { result: mutation } = renderHook(useUpdateClient, { wrapper });
    const request = deferPatch();
    const dto = { name: "Edited name", type: null };

    act(() => mutation.current.mutate({ id: 2, dto }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toMatchObject(dto));
    act(() => request.reject(new Error("PATCH failed")));

    await waitFor(() => expect(result.current.data).toBe(serverPages));
    expect(result.current.data?.pages[0].data[1]).toMatchObject({ name: row2.name, type: clientWithType.type });
    expect(mutation.current.isError).toBe(true);
    expect(setData).not.toHaveBeenCalled();
  });

  it.each(["delete", "edit"] as const)("projects a successful %s without a flash before reconciliation", async (kind) => {
    const displayed: Displayed[] = [];
    const { queryClient, result, rerender, wrapper } = dashboardFixture((value) => displayed.push(value));
    const { result: mutation } = renderHook(() => ({ remove: useDeleteClient(), edit: useUpdateClient() }), { wrapper });
    const refresh = deferGet();
    const edited = { ...clientWithType, name: "Edited name" };
    const confirmed = kind === "delete"
      ? { ...serverDue, counts: { starting: 1, ending: 1, total: 2 }, rows: [row1, row3] }
      : { ...serverDue, rows: [row1, edited, row3] };
    const request = deferred<{ data: { id: number } }>();
    if (kind === "delete") pendingDelete.mockReturnValueOnce(request.promise);
    else pendingPatch.mockReturnValueOnce(request.promise);
    const expectConfirmed = (value: Displayed) => {
      expect(value?.pages[0].data).toEqual(confirmed.rows);
      expect(value?.pages[0].counts).toEqual(confirmed.counts);
    };

    displayed.length = 0;
    act(() => {
      if (kind === "delete") mutation.current.remove.mutate(2);
      else mutation.current.edit.mutate({ id: 2, dto: { name: edited.name } });
    });
    await waitFor(() => expectConfirmed(result.current.data));
    expect(displayed.length).toBeGreaterThan(0);

    act(() => request.resolve({ data: { id: 2 } }));
    await waitFor(() => expect(mutation.current[kind === "delete" ? "remove" : "edit"].isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(dueKey)?.fetchStatus).toBe("fetching");
    rerender();
    expectConfirmed(result.current.data);
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);

    act(() => refresh.resolve(asPage(confirmed)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    displayed.forEach(expectConfirmed);
  });

  it("ignores an old dashboard response that arrives after a successful delete", async () => {
    const displayed: Displayed[] = [];
    const { queryClient, result, wrapper } = dashboardFixture((value) => displayed.push(value));
    const { result: mutation } = renderHook(useDeleteClient, { wrapper });
    const oldRefresh = deferGet();
    const newRefresh = deferGet();
    act(() => { void result.current.refetch(); });
    expect(get).toHaveBeenCalledTimes(1);

    const request = deferDelete();
    displayed.length = 0;
    act(() => mutation.current.mutate(2));
    await waitFor(() => expect(pendingDelete).toHaveBeenCalledWith("/clients/2"));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    act(() => request.resolve({ data: undefined }));
    await waitFor(() => expect(mutation.current.isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(2);

    const confirmed = { ...serverDue, rows: [row1, row3], counts: { starting: 1, ending: 1, total: 2 } };
    const fetchCount = queryClient.getQueryState(dueKey)?.dataUpdateCount;
    const stale = { ...serverDue, stats: { ...serverDue.stats, activeClients: 99 } };
    await act(async () => oldRefresh.resolve(asPage(stale)));
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    expect(queryClient.getQueryState(dueKey)?.dataUpdateCount).toBe(fetchCount);
    expectClientTwoHidden(result.current.data);

    act(() => newRefresh.resolve(asPage(confirmed)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expectClientTwoHidden(result.current.data);
    expect(result.current.data).toBe(queryClient.getQueryData(dueKey));
    displayed.forEach(expectClientTwoHidden);
  });
});

const nextDay = "2026-06-11";
const nextDueKey = dashboardQueryKeys.due(50, nextDay);
const editedName = "Confirmed edit";
const editedDue = { ...serverDue, rows: [row1, { ...clientWithType, name: editedName }, row3] };
const deletedDue = { ...serverDue, rows: [row1, row3], counts: { starting: 1, ending: 1, total: 2 } };
const newerDue = { ...serverDue, rows: [row1, { ...clientWithType, name: "Newer server name" }, row3] };
const clientChanges = ["delete", "edit"] as const;
type ClientChange = typeof clientChanges[number];
type DashboardFixture = ReturnType<typeof dashboardFixture>;

function startClientChange(kind: ClientChange, wrapper: DashboardFixture["wrapper"], id = 2) {
  const { result } = renderHook(() => ({ delete: useDeleteClient(), edit: useUpdateClient() }), { wrapper });
  const request = deferred<{ data: { id: number } | undefined }>();
  const apiCall = kind === "delete" ? pendingDelete : pendingPatch;
  apiCall.mockReturnValueOnce(request.promise);
  act(() => {
    if (kind === "delete") result.current.delete.mutate(id);
    else result.current.edit.mutate({ id, dto: { name: editedName } });
  });
  return {
    mutation: () => result.current[kind],
    started: () => waitFor(() => expect(apiCall).toHaveBeenCalledTimes(1)),
    succeed: () => act(() => request.resolve({ data: kind === "delete" ? undefined : { id } })),
    fail: () => act(() => request.reject(new Error(`${kind} failed`))),
  };
}

function rollOver(dashboard: DashboardFixture) {
  const request = deferGet();
  const callIndex = get.mock.calls.length;
  day = nextDay;
  dashboard.rerender();
  expect(get).toHaveBeenCalledTimes(callIndex + 1);
  // The current key has no data of its own. Anything displayed is the previous day's placeholder.
  expect(dashboard.queryClient.getQueryState(nextDueKey)).toMatchObject({
    data: undefined, status: "pending", fetchStatus: "fetching",
  });
  expect(dashboard.result.current.isLoading).toBe(false);
  return request;
}

function expectProjection(value: Displayed, expected: typeof serverDue) {
  expect(value?.pages[0].data).toEqual(expected.rows);
  expect(value?.pages[0].counts).toEqual(expected.counts);
}

describe("dashboard reconciliation without client cache writes", () => {
  function advanceClock() {
    let now = Date.now();
    jest.spyOn(Date, "now").mockImplementation(() => ++now);
  }

  it("never replays an older name after the later edit succeeds and reconciles", async () => {
    const displayedNames: (string | undefined)[] = [];
    const { queryClient, result, wrapper } = dashboardFixture((value) => displayedNames.push(value?.pages[0].data[1]?.name));
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();
    const nameA = "First edit";
    const nameB = "Second edit";
    const reconciled = { ...serverDue, rows: [row1, { ...clientWithType, name: nameB }, row3] };

    act(() => first.result.current.mutate({ id: 2, dto: { name: nameA } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe(nameA));
    act(() => second.result.current.mutate({ id: 2, dto: { name: nameB } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe(nameB));
    expect(first.result.current.isPending).toBe(true);
    expect(second.result.current.isPending).toBe(true);

    const refreshB = deferGet();
    const firstAcknowledgedRender = displayedNames.length;
    act(() => requestB.resolve({ data: { id: 2 } }));
    await waitFor(() => {
      expect(second.result.current.isSuccess).toBe(true);
      expect(result.current.isFetching).toBe(true);
    });
    expect(get).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    expect(first.result.current.isPending).toBe(true);
    expect(result.current.data?.pages[0].data[1]?.name).toBe(nameB);

    act(() => refreshB.resolve(asPage(reconciled)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(first.result.current.isPending).toBe(true);
    const afterRefreshB = result.current.data;
    expect(afterRefreshB?.pages[0].data[1]?.name).toBe(nameB);
    expect(afterRefreshB).toBe(queryClient.getQueryData(dueKey));

    const refreshA = deferGet();
    act(() => requestA.resolve({ data: { id: 2 } }));
    await waitFor(() => {
      expect(first.result.current.isSuccess).toBe(true);
      expect(result.current.isFetching).toBe(true);
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe(afterRefreshB);
    act(() => refreshA.resolve(asPage(reconciled)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.data).toBe(afterRefreshB);

    const afterAcknowledgement = displayedNames.slice(firstAcknowledgedRender);
    expect(afterAcknowledgement.length).toBeGreaterThan(0);
    expect(new Set(afterAcknowledgement)).toEqual(new Set([nameB]));
  });

  it("keeps another client's pending name after a later edit succeeds and reconciles", async () => {
    const displayedNames: (string | undefined)[] = [];
    const { queryClient, result, wrapper } = dashboardFixture((value) => displayedNames.push(value?.pages[0].data[1]?.name));
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();
    const nameA = "Pending client two";
    const nameB = "Confirmed client one";
    const reconciled = { ...serverDue, rows: [{ ...row1, name: nameB }, clientWithType, row3] };

    act(() => first.result.current.mutate({ id: 2, dto: { name: nameA } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe(nameA));
    act(() => second.result.current.mutate({ id: 1, dto: { name: nameB } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[0]?.name).toBe(nameB));
    expect(second.result.current.isPending).toBe(true);

    const refresh = deferGet();
    const firstAcknowledgedRender = displayedNames.length;
    act(() => requestB.resolve({ data: { id: 1 } }));
    await waitFor(() => {
      expect(second.result.current.isSuccess).toBe(true);
      expect(result.current.isFetching).toBe(true);
    });
    expect(first.result.current.isPending).toBe(true);

    act(() => refresh.resolve(asPage(reconciled)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(queryClient.getQueryData(dueKey)).toEqual(asInfinite(reconciled));
    expect(first.result.current.isPending).toBe(true);
    expect(new Set(displayedNames.slice(firstAcknowledgedRender))).toEqual(new Set([nameA]));

    act(() => requestA.reject(new Error("first PATCH failed")));
    await waitFor(() => expectProjection(result.current.data, reconciled));
  });

  it("keeps a later acknowledged null type over an older pending type through reconciliation", async () => {
    const displayedTypes: (string | null | undefined)[] = [];
    const { queryClient, result, wrapper } = dashboardFixture((value) => displayedTypes.push(value?.pages[0].data[1]?.type));
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();
    const reconciled = { ...serverDue, rows: [row1, { ...clientWithType, type: null }, row3] };

    act(() => first.result.current.mutate({ id: 2, dto: { type: "premium" } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.type).toBe("premium"));
    act(() => second.result.current.mutate({ id: 2, dto: { type: null } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.type).toBeNull());
    expect(second.result.current.isPending).toBe(true);

    const refresh = deferGet();
    const firstAcknowledgedRender = displayedTypes.length;
    act(() => requestB.resolve({ data: { id: 2 } }));
    await waitFor(() => {
      expect(second.result.current.isSuccess).toBe(true);
      expect(result.current.isFetching).toBe(true);
    });
    expect(first.result.current.isPending).toBe(true);

    act(() => refresh.resolve(asPage(reconciled)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(queryClient.getQueryData(dueKey)).toEqual(asInfinite(reconciled));
    expect(first.result.current.isPending).toBe(true);
    expect(new Set(displayedTypes.slice(firstAcknowledgedRender))).toEqual(new Set([null]));

    act(() => requestA.reject(new Error("first PATCH failed")));
    await waitFor(() => expect(first.result.current.isError).toBe(true));
  });

  it("keeps an older pending type when the later acknowledged edit only sent a name", async () => {
    const { result, wrapper } = dashboardFixture();
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();
    const dtoA = { name: "First edit", type: null };
    const dtoB = { name: "Second edit" };

    act(() => first.result.current.mutate({ id: 2, dto: dtoA }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toMatchObject(dtoA));
    act(() => second.result.current.mutate({ id: 2, dto: dtoB }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toMatchObject({ ...dtoB, type: dtoA.type }));

    const refresh = deferGet();
    act(() => requestB.resolve({ data: { id: 2 } }));
    await waitFor(() => {
      expect(second.result.current.isSuccess).toBe(true);
      expect(result.current.isFetching).toBe(true);
    });
    const reconciled = { ...serverDue, rows: [row1, { ...clientWithType, ...dtoB }, row3] };
    act(() => refresh.resolve(asPage(reconciled)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(first.result.current.isPending).toBe(true);
    expect(result.current.data?.pages[0].data[1]).toMatchObject({ ...dtoB, type: dtoA.type });

    act(() => requestA.reject(new Error("first PATCH failed")));
    await waitFor(() => expectProjection(result.current.data, reconciled));
  });

  it("does not suppress an older pending name when the later edit fails", async () => {
    const { result, wrapper } = dashboardFixture();
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();
    const nameA = "First edit";
    const nameB = "Second edit";

    act(() => first.result.current.mutate({ id: 2, dto: { name: nameA } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe(nameA));
    act(() => second.result.current.mutate({ id: 2, dto: { name: nameB } }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe(nameB));

    act(() => requestB.reject(new Error("second PATCH failed")));
    await waitFor(() => {
      expect(second.result.current.isError).toBe(true);
      expect(result.current.data?.pages[0].data[1]?.name).toBe(nameA);
    });
    expect(first.result.current.isPending).toBe(true);

    act(() => requestA.reject(new Error("first PATCH failed")));
    await waitFor(() => expect(result.current.data).toBe(serverPages));
  });

  it("keeps the fetched row when a delayed edit succeeds and displays it after reconciliation", async () => {
    // Disable structural sharing so the fetched row's reference can be checked directly.
    const { queryClient, result, rerender, wrapper } = dashboardFixture(undefined, true, createDashboardQueryClient(false));
    const change = startClientChange("edit", wrapper);
    await change.started();
    await waitFor(() => expectProjection(result.current.data, editedDue));

    const newerRow = { ...clientWithType, name: "Another user's edit", type: "premium" };
    const newer = { ...serverDue, rows: [row1, newerRow, row3] };
    const refresh = deferGet();
    // Two distinct GETs can finish in the same millisecond.
    jest.spyOn(Date, "now").mockReturnValue(Date.now());
    act(() => { void queryClient.invalidateQueries({ queryKey: ["dashboard"] }); });
    await act(async () => refresh.resolve(asPage(newer)));
    await waitFor(() => expect(result.current.data?.pages[0].data[1].type).toBe(newerRow.type));
    expect(change.mutation().isPending).toBe(true);
    expect(result.current.data?.pages[0].data[1].name).toBe(editedName);
    const fetched = queryClient.getQueryData<InfiniteData<DashboardDue>>(dueKey);
    const fetchedAt = queryClient.getQueryState(dueKey)?.dataUpdatedAt;
    expect(fetched?.pages[0].data[1]).toBe(newerRow);

    const reconcile = deferGet();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(dueKey)).toBe(fetched);
    expect(queryClient.getQueryData<InfiniteData<DashboardDue>>(dueKey)?.pages[0].data[1]).toBe(newerRow);
    rerender();
    expect(result.current.data?.pages[0].data[1]).toMatchObject({ name: editedName, type: newerRow.type });

    act(() => reconcile.resolve(asPage(newer)));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toBe(newerRow));
    expect(queryClient.getQueryState(dueKey)?.dataUpdatedAt).toBe(fetchedAt);
  });

  it("shows the reconciled name when the GET lands before the first success render", async () => {
    const displayedNames: (string | undefined)[] = [];
    const nameOfClientTwo = (value: Displayed) => value?.pages[0].data.find(({ id }) => id === clientWithType.id)?.name;
    const { queryClient, result, wrapper } = dashboardFixture((value) => displayedNames.push(nameOfClientTwo(value)));
    displayedNames.length = 0;
    const change = startClientChange("edit", wrapper);
    await change.started();
    await waitFor(() => expect(nameOfClientTwo(result.current.data)).toBe(editedName));
    expect(change.mutation().isPending).toBe(true);

    const newerName = "B other";
    const newer = { ...serverDue, rows: [row1, { ...clientWithType, name: newerName }, row3] };
    get.mockResolvedValueOnce(asPage(newer));
    change.succeed();
    await waitFor(() => {
      expect(change.mutation().isSuccess).toBe(true);
      expect(get).toHaveBeenCalledTimes(1);
      expect(result.current.isFetching).toBe(false);
    });

    expect(nameOfClientTwo(queryClient.getQueryData(dueKey))).toBe(newerName);
    expect(nameOfClientTwo(result.current.data)).toBe(newerName);
    expect(displayedNames).not.toContain(clientWithType.name);
  });

  it.each(clientChanges)("keeps an acknowledged %s projected after a stale refetch lands while pending", async (kind) => {
    advanceClock();
    const { queryClient, result, rerender, wrapper } = dashboardFixture();
    const change = startClientChange(kind, wrapper);
    const confirmed = kind === "delete" ? deletedDue : editedDue;
    await change.started();
    await waitFor(() => expectProjection(result.current.data, confirmed));
    const submittedAt = change.mutation().submittedAt;

    const stale = { ...serverDue, stats: { ...serverDue.stats, activeClients: 42 } };
    const refresh = deferGet();
    act(() => { void result.current.refetch(); });
    await act(async () => refresh.resolve(asPage(stale)));
    await waitFor(() => expect(result.current.data?.pages[0].stats).toEqual(stale.stats));
    expect(queryClient.getQueryState(dueKey)?.dataUpdatedAt).toBeGreaterThan(submittedAt);
    expect(change.mutation().isPending).toBe(true);

    const reconcile = deferGet();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(2);
    rerender();
    expectProjection(result.current.data, confirmed);

    act(() => reconcile.resolve(asPage(confirmed)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.data).toBe(queryClient.getQueryData(dueKey));
  });

  it.each(clientChanges)("projects a successful unobserved %s on the first display without changing the cache", async (kind) => {
    advanceClock();
    const queryClient = createDashboardQueryClient();
    queryClient.setQueryData(dueKey, serverPages);
    const wrapper = dashboardWrapper(queryClient);
    const change = startClientChange(kind, wrapper);
    await change.started();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    expect(queryClient.getQueryState(dueKey)?.isInvalidated).toBe(true);
    expect(get).not.toHaveBeenCalled();

    const refresh = deferGet();
    const displayed: Displayed[] = [];
    const { result } = mountDashboard(wrapper, (value) => displayed.push(value));
    const confirmed = kind === "delete" ? deletedDue : editedDue;
    expect(get).toHaveBeenCalledTimes(1);
    expectProjection(displayed[0], confirmed);

    act(() => refresh.resolve(asPage(confirmed)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.data).toBe(queryClient.getQueryData(dueKey));
    expect(result.current.data).toEqual(asInfinite(confirmed));
  });

  it("keeps a confirmed delete projected after its mutation is removed and a GET still returns the row", async () => {
    const queryClient = createDashboardQueryClient();
    queryClient.setQueryData(dueKey, serverPages);
    const wrapper = dashboardWrapper(queryClient);
    const change = startClientChange("delete", wrapper);
    await change.started();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    expect(queryClient.getQueryState(dueKey)?.isInvalidated).toBe(true);
    queryClient.getMutationCache().clear();
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);

    const refresh = deferGet();
    const displayed: Displayed[] = [];
    const { result, unmount } = mountDashboard(wrapper, (value) => displayed.push(value));
    expect(get).toHaveBeenCalledTimes(1);
    expectClientTwoHidden(displayed[0]);

    const stale = { ...serverDue, stats: { ...serverDue.stats, activeClients: 42 } };
    act(() => refresh.resolve(asPage(stale)));
    await waitFor(() => expect(result.current.data?.pages[0].stats).toEqual(stale.stats));
    expect(queryClient.getQueryData(dueKey)).toEqual(asInfinite(stale));
    expectClientTwoHidden(result.current.data);

    unmount();
    queryClient.removeQueries({ queryKey: ["dashboard", "overview", "due"] });
    const remountRefresh = deferGet();
    const remounted = mountDashboard(wrapper);
    act(() => remountRefresh.resolve(asPage(stale)));
    await waitFor(() => expectClientTwoHidden(remounted.result.current.data));
  });

  it("projects an unseen acknowledged edit over a pre-commit prefetch until the mount refetch lands", async () => {
    advanceClock();
    const queryClient = createDashboardQueryClient();
    const wrapper = dashboardWrapper(queryClient);
    const change = startClientChange("edit", wrapper);
    await change.started();
    get.mockResolvedValueOnce(asPage(newerDue));
    await queryClient.prefetchInfiniteQuery({ ...infiniteOptions, queryKey: dueKey });
    expect(queryClient.getQueryState(dueKey)?.dataUpdatedAt).toBeGreaterThan(change.mutation().submittedAt);
    expect(change.mutation().isPending).toBe(true);
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));

    const refresh = deferGet();
    const displayed: Displayed[] = [];
    const { result } = mountDashboard(wrapper, (value) => displayed.push(value));
    expect(get).toHaveBeenCalledTimes(2);
    expectProjection(displayed[0], editedDue);
    displayed.forEach((value) => expectProjection(value, editedDue));
    displayed.length = 0;
    act(() => refresh.resolve(asPage(newerDue)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    displayed.forEach((value) => expectProjection(value, newerDue));
  });

  it("does not end an acknowledged edit when a different client is deleted", async () => {
    const displayed: Displayed[] = [];
    const { queryClient, result, rerender, wrapper } = dashboardFixture((value) => displayed.push(value));
    const edit = startClientChange("edit", wrapper, 1);
    const editedFirst = { ...row1, name: editedName };
    await edit.started();
    await waitFor(() => expect(result.current.data?.pages[0].data[0]).toEqual(editedFirst));
    const editRefresh = deferGet();
    edit.succeed();
    await waitFor(() => expect(edit.mutation().isSuccess).toBe(true));
    rerender();
    expect(result.current.data?.pages[0].data[0]).toEqual(editedFirst);

    displayed.length = 0;
    const remove = startClientChange("delete", wrapper);
    const confirmed = { ...deletedDue, rows: [editedFirst, row3] };
    await remove.started();
    await waitFor(() => expectProjection(result.current.data, confirmed));
    const deleteRefresh = deferGet();
    remove.succeed();
    await waitFor(() => expect(remove.mutation().isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(2);
    rerender();
    expectProjection(result.current.data, confirmed);
    displayed.forEach((value) => expectProjection(value, confirmed));
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);

    act(() => {
      editRefresh.resolve(asPage(serverDue));
      deleteRefresh.resolve(asPage(confirmed));
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.data).toBe(queryClient.getQueryData(dueKey));
  });
});

it("keeps the observer's memoized placeholder after the previous key is updated", async () => {
  const queryClient = new QueryClient();
  const request = deferred<DashboardDue>();
  queryClient.setQueryData(dueKey, serverPages);
  const options = { ...infiniteOptions, queryFn: () => request.promise, staleTime: Infinity, placeholderData: keepPreviousData };
  const observer = new InfiniteQueryObserver(queryClient, { ...options, queryKey: dueKey });
  const unsubscribe = observer.subscribe(() => {});
  try {
    expect(observer.getCurrentResult().data).toBe(serverPages);
    observer.setOptions({ ...options, queryKey: nextDueKey });
    expect(observer.getCurrentResult().isPlaceholderData).toBe(true);
    const placeholder = observer.getCurrentResult().data;
    expect(placeholder).toBe(serverPages);

    queryClient.setQueryData(dueKey, asInfinite(editedDue));
    observer.updateResult();
    expect(queryClient.getQueryData(dueKey)).toEqual(asInfinite(editedDue));
    expect(observer.getCurrentResult().isPlaceholderData).toBe(true);
    expect(observer.getCurrentResult().data).toBe(placeholder);

    const fetched = { ...editedDue, asOf: nextDay };
    request.resolve(asInfinite(fetched).pages[0]);
    await waitFor(() => {
      expect(observer.getCurrentResult().isPlaceholderData).toBe(false);
      expect(observer.getCurrentResult().data).toEqual(asInfinite(fetched));
    });
  } finally {
    unsubscribe();
  }
});

describe("dashboard projection during the first load and day change", () => {
  it.each(clientChanges)("does not cancel or empty the first load during a pending %s", async (kind) => {
    const initial = deferGet();
    const { queryClient, result, wrapper } = dashboardFixture(undefined, false);
    expect(get).toHaveBeenCalledTimes(1);

    const change = startClientChange(kind, wrapper);
    await change.started();
    expect(change.mutation().isPending).toBe(true);
    expect(queryClient.getQueryState(dueKey)?.fetchStatus).toBe("fetching");
    expect(result.current.isLoading).toBe(true);
    expect(result.current.data).toBeUndefined();

    const confirmed = kind === "delete" ? deletedDue : editedDue;
    act(() => initial.resolve(asPage(serverDue)));
    await waitFor(() => expectProjection(result.current.data, confirmed));
    expect(queryClient.getQueryData(dueKey)).toEqual(asInfinite(serverDue));
    expect(change.mutation().isPending).toBe(true);

    get.mockResolvedValueOnce(asPage(confirmed));
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
  });

  it.each(clientChanges)("projects a pending %s over the placeholder without aborting the new day's GET, and keeps it after success", async (kind) => {
    const displayed: Displayed[] = [];
    const dashboard = dashboardFixture((value) => displayed.push(value));
    const { queryClient, result, rerender, wrapper } = dashboard;
    const newDayRequest = rollOver(dashboard);
    expect(result.current.data).toBe(serverPages);

    const change = startClientChange(kind, wrapper);
    await change.started();
    const confirmed = kind === "delete" ? deletedDue : editedDue;
    await waitFor(() => expectProjection(result.current.data, confirmed));
    expect(change.mutation().isPending).toBe(true);
    expect(queryClient.getQueryState(nextDueKey)?.fetchStatus).toBe("fetching");
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);

    displayed.length = 0;
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    rerender();
    expect(displayed.length).toBeGreaterThan(0);
    displayed.forEach((value) => {
      expect(value?.pages[0].asOf).toBe(summary.asOf);
      expectProjection(value, confirmed);
    });
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    expect(queryClient.getQueryState(nextDueKey)).toMatchObject({ data: undefined, fetchStatus: "fetching" });
    expect(get).toHaveBeenCalledTimes(1);

    const fetched = { ...confirmed, asOf: nextDay, stats: { ...confirmed.stats, activeClients: 42 } };
    act(() => newDayRequest.resolve(asPage(fetched)));
    await waitFor(() => expect(result.current.data).toEqual(asInfinite(fetched)));
    expect(result.current.data).toBe(queryClient.getQueryData(nextDueKey));
    for (const value of displayed) {
      if (value?.pages[0].asOf === nextDay) expect(value).toEqual(asInfinite(fetched));
      else expectProjection(value, confirmed);
    }
  });

  it.each(clientChanges)("restores the previous day's data when the %s fails during the placeholder", async (kind) => {
    const dashboard = dashboardFixture();
    const newDayRequest = rollOver(dashboard);
    const change = startClientChange(kind, dashboard.wrapper);
    await change.started();
    await waitFor(() => expectProjection(dashboard.result.current.data, kind === "delete" ? deletedDue : editedDue));

    change.fail();
    await waitFor(() => expect(change.mutation().isError).toBe(true));
    dashboard.rerender();
    expect(dashboard.result.current.data).toBe(serverPages);

    const fetched = { ...serverDue, asOf: nextDay };
    act(() => newDayRequest.resolve(asPage(fetched)));
    await waitFor(() => expect(dashboard.result.current.data).toEqual(asInfinite(fetched)));
  });

  async function settleDayOneEdit(dashboard: DashboardFixture) {
    const change = startClientChange("edit", dashboard.wrapper);
    await change.started();
    get.mockResolvedValueOnce(asPage(editedDue));
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    await waitFor(() => expect(dashboard.result.current.isFetching).toBe(false));
    expect(dashboard.result.current.data).toEqual(asInfinite(editedDue));
    return change;
  }

  async function refetchNewerName(dashboard: DashboardFixture, asOf = summary.asOf) {
    const newer = { ...newerDue, asOf };
    get.mockResolvedValueOnce(asPage(newer));
    await act(async () => { await dashboard.result.current.refetch(); });
    dashboard.rerender();
    expect(dashboard.queryClient.getQueryData(dashboardQueryKeys.due(50, asOf))).toEqual(asInfinite(newer));
    expect(dashboard.result.current.data).toEqual(asInfinite(newer));
    return newer;
  }

  it("does not cover a newer server name on the current key with a reconciled edit", async () => {
    const dashboard = dashboardFixture();
    await settleDayOneEdit(dashboard);
    await refetchNewerName(dashboard);
  });

  it("does not cover a newer server name after an edit succeeds during the placeholder", async () => {
    const dashboard = dashboardFixture();
    const newDayRequest = rollOver(dashboard);
    const change = startClientChange("edit", dashboard.wrapper);
    await change.started();
    await waitFor(() => expectProjection(dashboard.result.current.data, editedDue));

    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    const reconciled = { ...editedDue, asOf: nextDay };
    act(() => newDayRequest.resolve(asPage(reconciled)));
    await waitFor(() => expect(dashboard.result.current.data).toEqual(asInfinite(reconciled)));
    await refetchNewerName(dashboard, nextDay);
  });

  it("does not replay an edit from an earlier placeholder period at the next rollover", async () => {
    const dashboard = dashboardFixture();
    const { queryClient, result, rerender, wrapper } = dashboard;
    const dayTwoRequest = rollOver(dashboard);
    const change = startClientChange("edit", wrapper);
    const displayedName = () => result.current.data?.pages[0].data.find(({ id }) => id === clientWithType.id)?.name;

    await change.started();
    await waitFor(() => expect(displayedName()).toBe(editedName));
    expect(change.mutation().isPending).toBe(true);
    expect(result.current.data?.pages[0].asOf).toBe(summary.asOf);

    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    rerender();
    expect(displayedName()).toBe(editedName);
    expect(result.current.data?.pages[0].asOf).toBe(summary.asOf);

    const reconciled = { ...editedDue, asOf: nextDay };
    get.mockResolvedValueOnce(asPage(reconciled));
    act(() => dayTwoRequest.resolve(asPage(reconciled)));
    await waitFor(() => expect(result.current.data?.pages[0].asOf).toBe(nextDay));
    expect(displayedName()).toBe(editedName);

    const newer = await refetchNewerName(dashboard, nextDay);

    const dayThree = "2026-06-12";
    deferGet();
    day = dayThree;
    rerender();
    expect(get).toHaveBeenCalledTimes(4);
    expect(queryClient.getQueryState(dashboardQueryKeys.due(50, dayThree))).toMatchObject({
      data: undefined, status: "pending", fetchStatus: "fetching",
    });
    expect(change.mutation().isSuccess).toBe(true);
    expect(result.current.data?.pages[0].asOf).toBe(nextDay);
    expect(displayedName()).toBe(newer.rows.find(({ id }) => id === clientWithType.id)?.name);
  });

  it("does not replay an old succeeded edit over newer previous-day data at rollover", async () => {
    const dashboard = dashboardFixture();
    const oldEdit = await settleDayOneEdit(dashboard);
    const newer = await refetchNewerName(dashboard);

    const newDayRequest = rollOver(dashboard);
    expect(oldEdit.mutation().isSuccess).toBe(true);
    expect(dashboard.result.current.data).toEqual(asInfinite(newer));

    const fetched = { ...newer, asOf: nextDay };
    act(() => newDayRequest.resolve(asPage(fetched)));
    await waitFor(() => expect(dashboard.result.current.data).toEqual(asInfinite(fetched)));
  });
});

describe("dashboard snapshot identity at acknowledgement", () => {
  const reconciledRow = { ...clientWithType, name: newerDue.rows[1].name, type: "premium" };
  const reconciledDue = {
    ...newerDue,
    rows: [row1, reconciledRow, row3],
  };

  it("does not apply an unseen edit over its completed reconciliation GET on the same clock tick", async () => {
    const wallClock = jest.spyOn(Date, "now").mockReturnValue(Date.now());
    const client = createDashboardQueryClient();
    client.setQueryData(dueKey, serverPages);
    const wrapper = dashboardWrapper(client);
    const observer = new InfiniteQueryObserver(client, {
      ...infiniteOptions, queryKey: dueKey, staleTime: 300_000,
    });
    const stop = observer.subscribe(() => {});
    try {
      const mutation = renderHook(useUpdateClient, { wrapper });
      expect(client.getQueryState(dueKey)?.dataUpdateCount).toBe(1);
      get.mockResolvedValueOnce(asPage(reconciledDue));
      pendingPatch.mockResolvedValueOnce({ data: { id: 2 } });
      await act(async () => {
        await mutation.result.current.mutateAsync({ id: 2, dto: { name: editedName } });
      });
      await waitFor(() => expect(client.getQueryData(dueKey)).toEqual(asInfinite(reconciledDue)));
      expect(get).toHaveBeenCalledTimes(1);
      const [edit] = client.getMutationCache().getAll();
      expect(edit.state.status).toBe("success");
      expect(client.getQueryState(dueKey)).toMatchObject({
        dataUpdatedAt: edit.state.submittedAt, dataUpdateCount: 2, fetchStatus: "idle",
      });
      const dashboard = renderHook(useFixtureDue, { wrapper });
      expect(dashboard.result.current.isFetching).toBe(false);
      expect(dashboard.result.current.data?.pages[0].data[1]?.name).toBe(reconciledRow.name);
    } finally {
      stop();
      wallClock.mockRestore();
    }
  });

  it("shows a reconciliation GET inside the first placeholder render when the GET beat the rollover", async () => {
    const client = createDashboardQueryClient();
    client.setQueryData(dueKey, serverPages);
    const wrapper = dashboardWrapper(client);
    const request = deferPatch();
    const reconcile = deferred<ReturnType<typeof asPage>>();
    const nextDayRequest = deferred<ReturnType<typeof asPage>>();
    const dashboard = renderHook(useFixtureDue, { wrapper });
    const mutation = renderHook(useUpdateClient, { wrapper });
    get.mockReturnValueOnce(reconcile.promise).mockReturnValueOnce(nextDayRequest.promise);
    let done!: Promise<unknown>;
    act(() => { done = mutation.result.current.mutateAsync({ id: 2, dto: { name: editedName } }); });
    await waitFor(() => expect(dashboard.result.current.data?.pages[0].data[1]?.name).toBe(editedName));
    expect(client.getQueryState(dueKey)?.dataUpdateCount).toBe(1);
    await act(async () => {
      request.resolve({ data: { id: 2 } });
      await done;
    });
    await waitFor(() => expect(mutation.result.current.isSuccess).toBe(true));
    expect(dashboard.result.current.data?.pages[0].data[1]?.name).toBe(editedName);
    const watch = deferred<void>();
    const stop = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.query.state.dataUpdateCount === 2) watch.resolve();
    });
    try {
      await act(async () => {
        reconcile.resolve(asPage(reconciledDue));
        await watch.promise;
        expect(client.getQueryData(dueKey)).toEqual(asInfinite(reconciledDue));
        // Roll over before TanStack delivers the old query's landing notification to React.
        day = nextDay;
        dashboard.rerender();
      });
      expect(client.getQueryState(nextDueKey)?.fetchStatus).toBe("fetching");
      expect(client.getQueryData(nextDueKey)).toBeUndefined();
      // The placeholder got the reconciled snapshot. The type exists only on that snapshot.
      expect(dashboard.result.current.data?.pages[0].data[1]?.type).toBe(reconciledRow.type);
      expect(dashboard.result.current.data?.pages[0].data[1]?.name).toBe(reconciledRow.name);
    } finally {
      stop();
    }
  });

  it("keeps an acknowledged edit at rollover when only a pre-commit GET replaced the underlying snapshot", async () => {
    const client = createDashboardQueryClient();
    client.setQueryData(dueKey, serverPages);
    const wrapper = dashboardWrapper(client);
    const request = deferPatch();
    const beforeCommit = deferred<ReturnType<typeof asPage>>();
    const nextDayRequest = deferred<ReturnType<typeof asPage>>();
    const unusedReconcile = deferred<ReturnType<typeof asPage>>();
    const renamingOtherClient = { ...row3, name: "Other client's new value" };
    const dashboard = renderHook(useFixtureDue, { wrapper });
    const mutation = renderHook(useUpdateClient, { wrapper });
    get.mockReturnValueOnce(beforeCommit.promise).mockReturnValueOnce(unusedReconcile.promise)
      .mockReturnValueOnce(nextDayRequest.promise);
    let done!: Promise<unknown>;
    act(() => { done = mutation.result.current.mutateAsync({ id: 2, dto: { name: editedName } }); });
    await waitFor(() => expect(dashboard.result.current.data?.pages[0].data[1]?.name).toBe(editedName));
    let fetched!: Promise<unknown>;
    act(() => { fetched = client.invalidateQueries({ queryKey: dueKey }); });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await act(async () => {
      beforeCommit.resolve(asPage({ ...serverDue, rows: [row1, clientWithType, renamingOtherClient] }));
      await fetched;
      expect(client.getQueryState(dueKey)?.dataUpdateCount).toBe(2);
      expect(dashboard.result.current.data?.pages[0].data[2]?.name).toBe(row3.name);
      request.resolve({ data: { id: 2 } });
      await done;
      day = nextDay;
      dashboard.rerender();
    });
    await waitFor(() => expect(mutation.result.current.isSuccess).toBe(true));
    expect(client.getQueryData(nextDueKey)).toBeUndefined();
    expect(dashboard.result.current.data?.pages[0].data[2]?.name).toBe(renamingOtherClient.name);
    expect(dashboard.result.current.data?.pages[0].data[1]?.name).toBe(editedName);
  });

  it("lets reconciliation win on an equal timestamp when a mounted dashboard never rendered the pending edit", async () => {
    const wallClock = jest.spyOn(Date, "now").mockReturnValue(Date.now());
    const client = createDashboardQueryClient();
    client.setQueryData(dueKey, serverPages);
    const wrapper = dashboardWrapper(client);
    const observedStates: Array<string | undefined> = [];
    const dashboard = renderHook(() => {
      const due = useFixtureDue();
      observedStates.push(client.getMutationCache().getAll()[0]?.state.status);
      return due;
    }, { wrapper });
    const edit = renderHook(useUpdateClient, { wrapper });
    const landed = deferred<void>();
    const stop = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.query.state.dataUpdateCount === 2) landed.resolve();
    });
    try {
      pendingPatch.mockResolvedValueOnce({ data: { id: 2 } });
      get.mockResolvedValueOnce(asPage(reconciledDue));
      await act(async () => {
        await edit.result.current.mutateAsync({ id: 2, dto: { name: editedName } });
        await landed.promise;
        dashboard.rerender();
      });
      await waitFor(() => {
        expect(dashboard.result.current.data?.pages[0].data[1]?.type).toBe(reconciledRow.type);
        expect(dashboard.result.current.isFetching).toBe(false);
        expect(edit.result.current.isSuccess).toBe(true);
      });
      expect(observedStates).not.toContain("pending");
      const [mutation] = client.getMutationCache().getAll();
      expect(client.getQueryState(dueKey)).toMatchObject({
        dataUpdateCount: 2, dataUpdatedAt: mutation.state.submittedAt,
      });
      expect(dashboard.result.current.data?.pages[0].data[1]?.name).toBe(reconciledRow.name);
    } finally {
      stop();
      wallClock.mockRestore();
    }
  });

  it("keeps an edit observed as pending across unmount and acknowledgement until the remount refetch lands", async () => {
    const queryClient = createDashboardQueryClient();
    queryClient.setQueryData(dueKey, serverPages);
    const wrapper = dashboardWrapper(queryClient);
    const dashboard = mountDashboard(wrapper);
    const change = startClientChange("edit", wrapper);
    await change.started();
    await waitFor(() => expectProjection(dashboard.result.current.data, editedDue));
    expect(change.mutation().isPending).toBe(true);

    dashboard.unmount();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(get).not.toHaveBeenCalled();

    const refresh = deferGet();
    const remounted = mountDashboard(wrapper);
    expect(remounted.result.current.isFetching).toBe(true);
    expectProjection(remounted.result.current.data, editedDue);
    act(() => refresh.resolve(asPage(reconciledDue)));
    await waitFor(() => expectProjection(remounted.result.current.data, reconciledDue));
  });

  it("does not apply an acknowledged edit to the same count on a rebuilt dashboard query", async () => {
    const queryClient = createDashboardQueryClient();
    const cache = queryClient.getQueryCache();
    const wrapper = dashboardWrapper(queryClient);
    get.mockResolvedValueOnce(asPage(serverDue));
    const dashboard = mountDashboard(wrapper);
    await waitFor(() => expectProjection(dashboard.result.current.data, serverDue));
    const originalQuery = cache.find({ queryKey: dueKey, exact: true });

    const change = startClientChange("edit", wrapper);
    await change.started();
    await waitFor(() => expectProjection(dashboard.result.current.data, editedDue));
    expect(originalQuery?.state.dataUpdateCount).toBe(1);
    get.mockResolvedValueOnce(asPage(editedDue));
    change.succeed();
    await waitFor(() => {
      expect(change.mutation().isSuccess).toBe(true);
      expect(originalQuery?.state.dataUpdateCount).toBe(2);
      expect(dashboard.result.current.isFetching).toBe(false);
    });

    dashboard.unmount();
    if (!originalQuery) throw new Error("Missing original dashboard query");
    cache.remove(originalQuery);
    expect(cache.find({ queryKey: dueKey, exact: true })).toBeUndefined();
    const refresh = deferGet();
    const rebuilt = mountDashboard(wrapper);
    act(() => refresh.resolve(asPage(newerDue)));
    await waitFor(() => expect(rebuilt.result.current.isFetching).toBe(false));
    const rebuiltQuery = cache.find({ queryKey: dueKey, exact: true });
    expect(rebuiltQuery).not.toBe(originalQuery);
    expect(rebuiltQuery?.state.dataUpdateCount).toBe(1);
    expectProjection(rebuilt.result.current.data, newerDue);
  });

  it("keeps the hook's placeholder reference after a write to the previous day's cache", async () => {
    const dashboard = dashboardFixture();
    const newDayRequest = rollOver(dashboard);
    const placeholder = dashboard.result.current.data;
    expect(placeholder).toBe(serverPages);

    act(() => { dashboard.queryClient.setQueryData(dueKey, asInfinite(newerDue)); });
    dashboard.rerender();
    expect(dashboard.queryClient.getQueryData(dueKey)).toEqual(asInfinite(newerDue));
    expect(dashboard.result.current.data).toBe(placeholder);

    const fetched = { ...newerDue, asOf: nextDay };
    act(() => newDayRequest.resolve(asPage(fetched)));
    await waitFor(() => expect(dashboard.result.current.data).toEqual(asInfinite(fetched)));
  });

  it("keeps separate placeholder counts for two dashboards displaying the same snapshot object", async () => {
    const queryClient = createDashboardQueryClient();
    queryClient.setQueryData(dueKey, serverPages);

    function mountWithDay() {
      let instanceDay = summary.asOf;
      const dashboard = renderHook(() => useDashboardDue(instanceDay), { wrapper: dashboardWrapper(queryClient) });
      return {
        ...dashboard,
        goToNextDay() {
          instanceDay = nextDay;
          dashboard.rerender();
        },
      };
    }

    const first = mountWithDay();
    const second = mountWithDay();
    expect(first.result.current.data).toBe(serverPages);
    expect(second.result.current.data).toBe(serverPages);
    const change = startClientChange("edit", dashboardWrapper(queryClient));
    await change.started();
    await waitFor(() => expectProjection(second.result.current.data, editedDue));
    expect(queryClient.getQueryState(dueKey)?.dataUpdateCount).toBe(1);

    const reconcile = deferGet();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(1);
    const nextDayRequest = deferGet();
    first.goToNextDay();
    expect(queryClient.getQueryData(nextDueKey)).toBeUndefined();
    expectProjection(first.result.current.data, editedDue);

    act(() => reconcile.resolve(asPage(serverDue)));
    await waitFor(() => expect(second.result.current.isFetching).toBe(false));
    expect(queryClient.getQueryState(dueKey)?.dataUpdateCount).toBe(2);
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    expect(second.result.current.data).toBe(serverPages);

    second.goToNextDay();
    expect(second.result.current.data).toBe(serverPages);
    first.rerender();
    expectProjection(first.result.current.data, editedDue);

    const fetched = { ...reconciledDue, asOf: nextDay };
    act(() => nextDayRequest.resolve(asPage(fetched)));
    await waitFor(() => {
      expect(first.result.current.data).toEqual(asInfinite(fetched));
      expect(second.result.current.data).toEqual(asInfinite(fetched));
    });
  });
});

const clientHookFamilies = [
  { family: "legacy", useEdit: useUpdateClient, useRemove: useDeleteClient },
  { family: "feature", useEdit: useFeatureUpdate, useRemove: useFeatureDelete },
];

it.each(clientHookFamilies)("keeps a $family acknowledged edit on a frozen placeholder after its source advances", async ({ useEdit }) => {
  const dashboard = dashboardFixture();
  const { queryClient, result, wrapper } = dashboard;
  const edit = renderHook(useEdit, { wrapper });
  const save = deferPatch();
  const displayedRow = () => result.current.data?.pages[0].data[1];

  act(() => edit.result.current.mutate({ id: 2, dto: { name: editedName } }));
  await waitFor(() => expect(displayedRow()?.name).toBe(editedName));
  expect(edit.result.current.isPending).toBe(true);

  const oldDayRequest = deferGet();
  let oldDayFetch!: Promise<void>;
  act(() => { oldDayFetch = queryClient.invalidateQueries({ queryKey: dueKey, exact: true }); });
  expect(queryClient.getQueryState(dueKey)).toMatchObject({ dataUpdateCount: 1, fetchStatus: "fetching" });
  const nextDayRequest = rollOver(dashboard);
  expect(result.current.isPlaceholderData).toBe(true);
  expect(result.current.data?.pages[0].asOf).toBe(summary.asOf);

  const refreshedRow = { ...row3, name: "Other client's refreshed name" };
  await act(async () => {
    oldDayRequest.resolve(asPage({ ...serverDue, rows: [row1, clientWithType, refreshedRow] }));
    await oldDayFetch;
  });
  expect(queryClient.getQueryState(dueKey)?.dataUpdateCount).toBe(2);
  expect(queryClient.getQueryData<InfiniteData<DashboardDue>>(dueKey)?.pages[0].data[2].name).toBe(refreshedRow.name);
  expect(result.current.data?.pages[0].data[2].name).toBe(row3.name);
  expect(displayedRow()?.name).toBe(editedName);

  act(() => save.resolve({ data: { id: 2 } }));
  await waitFor(() => expect(edit.result.current.isSuccess).toBe(true));
  dashboard.rerender();
  expect(result.current.isPlaceholderData).toBe(true);
  expect(result.current.data?.pages[0].data[2].name).toBe(row3.name);
  expect(displayedRow()?.name).toBe(editedName);

  act(() => nextDayRequest.resolve(asPage({ ...editedDue, asOf: nextDay })));
  await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
  expect(result.current.data?.pages[0].asOf).toBe(nextDay);
  expect(displayedRow()?.name).toBe(editedName);
});

it.each(clientHookFamilies)("keeps the reconciled server name on a placeholder captured after a $family edit", async ({ useEdit }) => {
  const dashboard = dashboardFixture();
  const { queryClient, result, wrapper } = dashboard;
  const edit = renderHook(useEdit, { wrapper });
  const save = deferPatch();
  const displayedName = () => result.current.data?.pages[0].data[1].name;

  act(() => edit.result.current.mutate({ id: 2, dto: { name: editedName } }));
  await waitFor(() => expect(displayedName()).toBe(editedName));
  const reconciliation = deferGet();
  act(() => save.resolve({ data: { id: 2 } }));
  await waitFor(() => expect(edit.result.current.isSuccess).toBe(true));
  expect(queryClient.getQueryState(dueKey)).toMatchObject({ dataUpdateCount: 1, fetchStatus: "fetching" });

  act(() => reconciliation.resolve(asPage(newerDue)));
  await waitFor(() => expect(displayedName()).toBe("Newer server name"));
  expect(queryClient.getQueryState(dueKey)?.dataUpdateCount).toBe(2);

  rollOver(dashboard);
  expect(result.current.isPlaceholderData).toBe(true);
  expect(result.current.data?.pages[0].asOf).toBe(summary.asOf);
  expect(displayedName()).toBe("Newer server name");
});

describe.each(clientHookFamilies)("$family client mutations on the desktop dashboard", ({ useEdit, useRemove }) => {
  it("projects a pending delete, rolls it back on failure and invalidates overview on settlement", async () => {
    const { queryClient, result, wrapper } = dashboardFixture();
    const invalidations = jest.spyOn(queryClient, "invalidateQueries");
    const removal = renderHook(useRemove, { wrapper });
    const request = deferDelete();

    act(() => removal.result.current.mutate(2));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    expect(invalidations).not.toHaveBeenCalledWith({ queryKey: ["dashboard", "overview"] });

    const refresh = deferGet();
    act(() => request.reject(new Error("delete denied")));
    await waitFor(() => {
      expect(removal.result.current.status).toBe("error");
      expect(result.current.data).toBe(serverPages);
    });
    expect(invalidations).toHaveBeenCalledWith({ queryKey: ["dashboard", "overview"] });
    expect(get).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);
    act(() => refresh.resolve(asPage(serverDue)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
  });

  it("projects only name/type from a pending edit and restores the server row on failure", async () => {
    const { queryClient, result, wrapper } = dashboardFixture();
    const invalidations = jest.spyOn(queryClient, "invalidateQueries");
    const edit = renderHook(useEdit, { wrapper });
    const request = deferPatch();

    act(() => edit.result.current.mutate({
      id: 2, dto: { name: "Edited name", type: null, birthday: "900101" },
    }));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]).toEqual({
      ...clientWithType, name: "Edited name", type: null,
    }));
    expect(queryClient.getQueryData(dueKey)).toBe(serverPages);

    act(() => request.reject(new Error("edit denied")));
    await waitFor(() => {
      expect(edit.result.current.status).toBe("error");
      expect(result.current.data).toBe(serverPages);
    });
    expect(invalidations).not.toHaveBeenCalledWith({ queryKey: ["dashboard", "overview"] });
  });

  it.each([false, true])("reconciles the edit when the GET lands before success = %s", async (getLandsFirst) => {
    const queryClient = createDashboardQueryClient();
    const observed: Array<{ status?: string; name?: string }> = [];
    const { result, wrapper, rerender } = dashboardFixture((data) => {
      observed.push({
        status: queryClient.getMutationCache().find({ mutationKey: clientMutationKeys.update() })?.state.status,
        name: data?.pages[0].data[1]?.name,
      });
    }, true, queryClient);
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const clientList = deferred<DashboardDue["data"]>();
    const refetchClients = jest.fn(() => clientList.promise);
    const stop = new QueryObserver(queryClient, {
      queryKey: ["clients", "test-list"],
      initialData: [],
      queryFn: refetchClients,
      staleTime: Infinity,
    }).subscribe(() => {});
    try {
      const edit = renderHook(useEdit, { wrapper });
      const request = deferPatch();
      const dashboardGet = deferGet();
      let mutationDone!: Promise<unknown>;
      const didSettle = jest.fn();
      act(() => {
        mutationDone = edit.result.current.mutateAsync({ id: 2, dto: { name: "Edited name" } });
        void mutationDone.then(didSettle);
      });
      await waitFor(() => expect(result.current.data?.pages[0].data[1].name).toBe("Edited name"));

      act(() => request.resolve({ data: { id: 2 } }));
      await waitFor(() => {
        expect(refetchClients).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledTimes(1);
      });
      expect(edit.result.current.status).toBe("pending");
      expect(didSettle).not.toHaveBeenCalled();
      expect(result.current.data?.pages[0].data[1].name).toBe("Edited name");
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "overview"] });

      if (getLandsFirst) {
        act(() => dashboardGet.resolve(asPage(newerDue)));
        await waitFor(() => expect(queryClient.getQueryState(dueKey)?.dataUpdateCount).toBe(2));
        expect(queryClient.getQueryData(dueKey)).toEqual(asInfinite(newerDue));
        expect(didSettle).not.toHaveBeenCalled();
        rerender();
        expect(result.current.data?.pages[0].data[1].name).toBe("Edited name");
      }

      await act(async () => {
        clientList.resolve([]);
        await mutationDone;
      });
      await waitFor(() => expect(edit.result.current.status).toBe("success"));
      rerender();
      expect(didSettle).toHaveBeenCalledTimes(1);

      if (!getLandsFirst) {
        expect(result.current.isFetching).toBe(true);
        expect(result.current.data?.pages[0].data[1].name).toBe("Edited name");
        expect(observed.find(({ status }) => status === "success")?.name).toBe("Edited name");
        act(() => dashboardGet.resolve(asPage(newerDue)));
        await waitFor(() => expect(result.current.data?.pages[0].data[1].name).toBe("Newer server name"));
      } else {
        expect(observed.find(({ status }) => status === "success")?.name).toBe("Newer server name");
      }
      expect(result.current.data).toBe(queryClient.getQueryData(dueKey));
    } finally {
      stop();
    }
  });

  it.each(["mutate", "mutateAsync"] as const)("copies each %s call's variables even when the caller reuses its object", async (method) => {
    const queryClient = createDashboardQueryClient();
    const { result } = renderHook(useEdit, { wrapper: dashboardWrapper(queryClient) });
    const caller = { id: 2, dto: { name: "Edited name" } };
    const first = deferPatch();
    const second = deferPatch();
    const requests: Promise<unknown>[] = [];
    act(() => {
      for (let i = 0; i < 2; i++) {
        if (method === "mutate") result.current.mutate(caller);
        else requests.push(result.current.mutateAsync(caller));
      }
    });
    const done = Promise.allSettled(requests);
    await waitFor(() => expect(pendingPatch).toHaveBeenCalledTimes(2));

    const edits = queryClient.getMutationCache().findAll({ mutationKey: clientMutationKeys.update(), exact: true });
    expect(edits).toHaveLength(2);
    const [a, b] = edits;
    expect(a.state.variables).toEqual(caller);
    expect(b.state.variables).toEqual(caller);
    expect(a.state.variables).not.toBe(caller);
    expect(b.state.variables).not.toBe(caller);
    expect(a.state.variables).not.toBe(b.state.variables);

    await act(async () => {
      first.reject(new Error("first edit denied"));
      second.reject(new Error("second edit denied"));
      await done;
    });
  });
});

describe.each(clientHookFamilies)("$family client mutations during a first dashboard request", ({ useEdit, useRemove }) => {
  async function saveRename(wrapper: DashboardFixture["wrapper"]) {
    const edit = renderHook(useEdit, { wrapper });
    const patch = deferPatch();
    let saved!: Promise<unknown>;
    act(() => {
      saved = edit.result.current.mutateAsync({ id: 2, dto: { name: "Edited name" } });
    });
    await waitFor(() => expect(pendingPatch).toHaveBeenCalledWith("/clients/2", { name: "Edited name" }));
    await act(async () => {
      patch.resolve({ data: { id: 2 } });
      await saved;
    });
  }

  async function saveClientName(wrapper: DashboardFixture["wrapper"], id: number, name: string) {
    const edit = renderHook(useEdit, { wrapper });
    pendingPatch.mockResolvedValueOnce({ data: { id } });
    await act(async () => { await edit.result.current.mutateAsync({ id, dto: { name } }); });
    expect(pendingPatch).toHaveBeenLastCalledWith(`/clients/${id}`, { name });
    edit.unmount();
  }

  it.each([
    { scenario: "shares one reconciliation request for two saved renames", rejectThird: false },
    { scenario: "keeps the successful reconciliation even if a third GET would fail", rejectThird: true },
  ])("$scenario", async ({ rejectThird }) => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    expect(get).toHaveBeenCalledTimes(1);

    await saveClientName(wrapper, 1, "First edited name");
    await saveClientName(wrapper, 2, "Second edited name");
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    if (rejectThird) get.mockRejectedValueOnce(new Error("unexpected third dashboard GET"));
    act(() => first.resolve(asPage(serverDue)));
    const names = () => result.current.data?.pages[0].data.map((row) => row.name);
    await waitFor(() => expect(names()).toEqual(["First edited name", "Second edited name", "셋째 고객"]));
    if (!rejectThird) expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage({
      ...serverDue,
      rows: [{ ...row1, name: "First server name" }, { ...clientWithType, name: "Second server name" }, row3],
    })));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect({ names: names(), isError: result.current.isError, gets: get.mock.calls.length }).toEqual({
      names: ["First server name", "Second server name", "셋째 고객"], isError: false, gets: 2,
    });
  });

  it("shares one reconciliation request for a delete and a saved rename", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    expect(get).toHaveBeenCalledTimes(1);

    const removal = renderHook(useRemove, { wrapper });
    pendingDelete.mockResolvedValueOnce({ data: undefined });
    await act(async () => { await removal.result.current.mutateAsync(2); });
    expect(pendingDelete).toHaveBeenCalledWith("/clients/2");
    removal.unmount();
    await saveClientName(wrapper, 1, "First edited name");
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage(serverDue)));
    const names = () => result.current.data?.pages[0].data.map((row) => row.name);
    await waitFor(() => expect(names()).toEqual(["First edited name", "셋째 고객"]));
    expectClientTwoHidden(result.current.data);
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage({ ...deletedDue, rows: [{ ...row1, name: "First server name" }, row3] })));
    await waitFor(() => expect(names()).toEqual(["First server name", "셋째 고객"]));
    expectClientTwoHidden(result.current.data);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("keeps the saved name through the first load until a second request lands", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    expect(get).toHaveBeenCalledTimes(1);

    await saveRename(wrapper);
    expect(result.current.data).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage(serverDue)));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe("Edited name"));
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage(newerDue)));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe("Newer server name"));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("keeps the saved name through rollover and the new day's first response", async () => {
    const dashboard = dashboardFixture();
    const { result, wrapper } = dashboard;
    const first = rollOver(dashboard);
    await saveRename(wrapper);
    expect(result.current.isPlaceholderData).toBe(true);
    expect(result.current.data?.pages[0].data[1]?.name).toBe("Edited name");
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage({ ...serverDue, asOf: nextDay })));
    await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
    expect(result.current.data?.pages[0].data[1]?.name).toBe("Edited name");
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage({ ...newerDue, asOf: nextDay })));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe("Newer server name"));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("uses the server name when the first request fails and the second lands", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    await saveRename(wrapper);
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.reject(new Error("first dashboard request failed")));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));

    act(() => second.resolve(asPage(newerDue)));
    await waitFor(() => expect(result.current.data?.pages[0].data[1]?.name).toBe("Newer server name"));
    expect(get).toHaveBeenCalledTimes(2);
  });

  function createRetryQueryClient() {
    return new QueryClient({
      defaultOptions: {
        queries: {
          retry: (failureCount: number, error: Error) => failureCount < 1 && error.message === "retryable",
          retryDelay: 0,
        },
        mutations: { retry: false },
      },
    });
  }

  it("shows the server name on the first render after a post-save retry, even if reconciliation fails", async () => {
    const first = deferGet();
    const displayed: Displayed[] = [];
    const { queryClient, result, wrapper } = dashboardFixture(
      (value) => displayed.push(value), false, createRetryQueryClient(),
    );
    expect(get).toHaveBeenCalledTimes(1);
    await saveRename(wrapper);
    expect(get).toHaveBeenCalledTimes(1);

    const retry = deferGet();
    act(() => first.reject(new Error("retryable")));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    get.mockRejectedValueOnce(new Error("follow-up failed"));

    act(() => retry.resolve(asPage(newerDue)));
    await waitFor(() => expect(result.current.data?.pages[0].data).toHaveLength(3));
    const firstWithRows = displayed.find((value) => value?.pages[0].data.length);
    expect(firstWithRows?.pages[0].data[1]?.name).toBe("Newer server name");
    expect(get).toHaveBeenCalledTimes(3);

    await waitFor(() => expect(result.current.isRefetchError).toBe(true));
    expect(queryClient.getQueryState(dueKey)).toMatchObject({ dataUpdateCount: 1, fetchStatus: "idle" });
    expect(result.current.data?.pages[0].data[1]?.name).toBe("Newer server name");
    expect(displayed.map((value) => value?.pages[0].data[1]?.name)).not.toContain("Edited name");
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("shows the server name on the first new-day render after a post-save retry", async () => {
    const displayed: Displayed[] = [];
    const dashboard = dashboardFixture((value) => displayed.push(value), true, createRetryQueryClient());
    const { result, wrapper } = dashboard;
    expect(result.current.data?.pages[0].asOf).toBe(summary.asOf);
    expect(result.current.data?.pages[0].data[1]?.name).toBe("둘째 고객");

    const first = rollOver(dashboard);
    await saveRename(wrapper);
    expect(result.current.isPlaceholderData).toBe(true);
    expect(result.current.data?.pages[0].data[1]?.name).toBe("Edited name");
    expect(get).toHaveBeenCalledTimes(1);

    const retry = deferGet();
    act(() => first.reject(new Error("retryable")));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    const followUp = deferGet();
    const newDayResponse = asPage({ ...newerDue, asOf: nextDay });
    act(() => retry.resolve(newDayResponse));

    await waitFor(() => expect(result.current.data?.pages[0].asOf).toBe(nextDay));
    const firstNewDay = displayed.find((value) => value?.pages[0].asOf === nextDay);
    expect(firstNewDay?.pages[0].data[1]?.name).toBe("Newer server name");
    expect(result.current.isPlaceholderData).toBe(false);
    expect(get).toHaveBeenCalledTimes(3);

    act(() => followUp.resolve(newDayResponse));
    await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
    expect(result.current.data?.pages[0].data[1]?.name).toBe("Newer server name");
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("shows the server name on the first render when the paused request starts after the save", async () => {
    onlineManager.setOnline(false);
    try {
      const queryClient = createDashboardQueryClient();
      const wrapper = dashboardWrapper(queryClient);
      const edit = renderHook(useEdit, { wrapper });
      const patch = deferPatch();
      let saved!: Promise<unknown>;
      act(() => {
        onlineManager.setOnline(true);
        saved = edit.result.current.mutateAsync({ id: 2, dto: { name: "Edited name" } });
      });
      await waitFor(() => expect(pendingPatch).toHaveBeenCalledWith("/clients/2", { name: "Edited name" }));

      act(() => onlineManager.setOnline(false));
      const first = deferGet();
      const followUp = deferGet();
      const displayed: Displayed[] = [];
      const { result } = mountDashboard(wrapper, (value) => displayed.push(value));
      expect(get).toHaveBeenCalledTimes(0);
      expect(queryClient.getQueryState(dueKey)?.fetchStatus).toBe("paused");
      await act(async () => {
        patch.resolve({ data: { id: 2 } });
        await saved;
      });
      expect(get).toHaveBeenCalledTimes(0);

      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
      act(() => first.resolve(asPage(newerDue)));
      await waitFor(() => expect(result.current.data?.pages[0].data).toHaveLength(3));
      const firstWithRows = displayed.find((value) => value?.pages[0].data.length);
      expect(firstWithRows?.pages[0].data[1]?.name).toBe("Newer server name");
      expect(get).toHaveBeenCalledTimes(2);

      act(() => followUp.resolve(asPage(newerDue)));
      await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("hides a confirmed deletion in the first response and requests a second", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    const removal = renderHook(useRemove, { wrapper });
    const request = deferDelete();
    let deleted!: Promise<unknown>;
    act(() => { deleted = removal.result.current.mutateAsync(2); });
    await waitFor(() => expect(pendingDelete).toHaveBeenCalledWith("/clients/2"));
    await act(async () => {
      request.resolve({ data: undefined });
      await deleted;
    });
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage(serverDue)));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage(deletedDue)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("does not refetch the replacement dashboard after an authority reset", async () => {
    const first = deferGet();
    const queryClient = createDashboardQueryClient();
    const wrapper = dashboardWrapper(queryClient);
    const branchA = mountDashboard(wrapper);
    await saveRename(wrapper);
    expect(get).toHaveBeenCalledTimes(1);

    branchA.unmount();
    await act(async () => resetAuthorityState(queryClient));
    const next = deferGet();
    const branchB = mountDashboard(wrapper);
    expect(get).toHaveBeenCalledTimes(2);

    await act(async () => first.resolve(asPage(serverDue)));
    expect(branchB.result.current.data).toBeUndefined();
    act(() => next.resolve(asPage({
      ...serverDue,
      rows: [{ ...row3, id: 901, name: "Branch B" }],
      counts: { starting: 0, ending: 1, total: 1 },
    })));
    await waitFor(() => expect(branchB.result.current.data?.pages[0].data.map(({ id, name }) => ({ id, name })))
      .toEqual([{ id: 901, name: "Branch B" }]));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("reconciles on remount when the first request lands without an observer", async () => {
    const first = deferGet();
    const wrapper = dashboardWrapper(createDashboardQueryClient());
    const dashboard = mountDashboard(wrapper);
    expect(get).toHaveBeenCalledTimes(1);
    dashboard.unmount();

    await saveRename(wrapper);
    await act(async () => first.resolve(asPage(serverDue)));
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    const remounted = mountDashboard(wrapper);
    expect(remounted.result.current.data?.pages[0].data[1]?.name).toBe("Edited name");
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage(newerDue)));
    await waitFor(() => expect(remounted.result.current.data?.pages[0].data[1]?.name).toBe("Newer server name"));
    expect(get).toHaveBeenCalledTimes(2);
  });
});

it.each(["success", "error"] as const)("never writes old dashboard rows after a real authority reset and late delete %s", async (status) => {
  get.mockResolvedValueOnce(asPage(serverDue));
  const { queryClient, unmount, wrapper, result } = (() => {
    const queryClient = createDashboardQueryClient();
    const wrapper = dashboardWrapper(queryClient);
    return { queryClient, wrapper, ...mountDashboard(wrapper) };
  })();
  const cacheEntries = () => queryClient.getQueriesData({ queryKey: ["dashboard"] });
  await waitFor(() => expect(result.current.data).toEqual(asInfinite(serverDue)));

  const snapshots: unknown[] = [];
  const stop = queryClient.getQueryCache().subscribe(() => {
    snapshots.push(...cacheEntries().map(([, snapshot]) => snapshot));
  });
  try {
    const removal = renderHook(useDeleteClient, { wrapper });
    const request = deferDelete();
    act(() => removal.result.current.mutate(2));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(cacheEntries()).toEqual([[dueKey, asInfinite(serverDue)]]);

    unmount();
    await act(async () => resetAuthorityState(queryClient));
    expect(cacheEntries()).toEqual([]);
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);

    act(() => {
      if (status === "success") request.resolve({ data: undefined });
      else request.reject(new Error("old authority's delete failed"));
    });
    await waitFor(() => expect(removal.result.current.status).toBe(status));
    expect(cacheEntries()).toEqual([]);

    const next = deferGet();
    const branchB = {
      ...serverDue, rows: [{ ...row3, id: 901, name: "Branch B" }],
      counts: { starting: 0, ending: 1, total: 1 },
    };
    const remounted = mountDashboard(wrapper);
    expect(remounted.result.current.data).toBeUndefined();
    expect(remounted.result.current.isPlaceholderData).toBe(false);
    expect(cacheEntries()).toEqual([[dueKey, undefined]]);

    act(() => next.resolve(asPage(branchB)));
    await waitFor(() => expect(remounted.result.current.data?.pages[0].data.map(({ id }) => id)).toEqual([901]));
    expect(remounted.result.current.data?.pages[0].data[0].name).toBe("Branch B");
    expect(cacheEntries()).toEqual([[dueKey, asInfinite(branchB)]]);
    expect(snapshots).toContain(undefined);
    for (const snapshot of snapshots) {
      if (snapshot !== undefined) expect([asInfinite(serverDue), asInfinite(branchB)]).toContainEqual(snapshot);
    }
  } finally {
    stop();
  }
});

it("keeps the fetched data reference across rerenders when no operation applies", async () => {
  get.mockResolvedValueOnce(asPage(serverDue));
  const { queryClient, result, rerender } = dashboardFixture(undefined, false);
  await waitFor(() => expect(result.current.isSuccess).toBe(true));

  const cached = queryClient.getQueryData(dueKey);
  expect(result.current.data).toBe(cached);
  rerender();
  expect(result.current.data).toBe(cached);
});

it("preserves pagination and shares every unchanged page or rows array when page two is edited or deleted", async () => {
  const counts = { starting: 2, ending: 1, total: 3 };
  const first = { ...asPage(serverDue).data, data: [row1], page: 1, totalPages: 3, counts };
  const second = { ...first, page: 2, data: [row3] };
  const last = { ...first, page: 3, data: [clientWithType, row3] }; // Servers may repeat an ID across pages.
  get.mockResolvedValueOnce({ data: first }).mockResolvedValueOnce({ data: second });
  const { queryClient, result, wrapper } = dashboardFixture(undefined, false);
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => { await result.current.fetchNextPage({ cancelRefetch: false }); });

  await waitFor(() => expect(result.current.data?.pages.map(({ data }) => data.map(({ id }) => id))).toEqual([[1], [3]]));
  const before = result.current.data?.pages;
  const edit = renderHook(useUpdateClient, { wrapper });
  const edited = deferPatch();
  act(() => edit.result.current.mutate({ id: 3, dto: { name: "Page two edit" } }));
  await waitFor(() => expect(result.current.data?.pages[1].data[0].name).toBe("Page two edit"));
  expect(result.current.data?.pages[0]).toBe(before?.[0]);

  get.mockResolvedValueOnce({ data: last });
  await act(async () => { await result.current.fetchNextPage({ cancelRefetch: false }); });
  await waitFor(() => expect(result.current.data?.pageParams).toEqual([1, 2, 3]));
  expect(get.mock.calls.map(([, config]) => config?.params)).toEqual([
    { page: 1, limit: 50 }, { page: 2, limit: 50 }, { page: 3, limit: 50 },
  ]);
  const cached = queryClient.getQueryData<InfiniteData<DashboardDue>>(dueKey);
  expect(result.current.data?.pages[1].data[0].name).toBe("Page two edit");
  expect(result.current.data?.pages[2].data[1].name).toBe("Page two edit");
  expect(result.current.hasNextPage).toBe(false);

  const remove = renderHook(useDeleteClient, { wrapper });
  const removal = deferDelete();
  act(() => remove.result.current.mutate(3));
  await waitFor(() => expect(result.current.data?.pages.map(({ data }) => data.map(({ id }) => id))).toEqual([[1], [], [2]]));
  const projected = result.current.data?.pages ?? [];
  expect(projected.map(({ counts: pageCounts }) => pageCounts)).toEqual([
    { starting: 2, ending: 0, total: 2 },
    { starting: 2, ending: 0, total: 2 },
    { starting: 2, ending: 0, total: 2 },
  ]);
  expect(projected.map(({ total }) => total)).toEqual([2, 2, 2]);
  expect(projected.map(({ page, totalPages }) => [page, totalPages])).toEqual([[1, 3], [2, 3], [3, 3]]);
  projected.forEach((page, i) => {
    expect(page).not.toBe(cached?.pages[i]);
    expect(page.stats).toBe(cached?.pages[i].stats);
  });
  expect(projected[0].data).toBe(cached?.pages[0].data);
  expect(queryClient.getQueryData(dueKey)).toBe(cached);

  const refresh = deferGet();
  await act(async () => {
    edited.reject(new Error("edit denied"));
    removal.reject(new Error("delete denied"));
  });
  await waitFor(() => expect(result.current.data).toBe(cached));
  get.mockResolvedValueOnce({ data: second }).mockResolvedValueOnce({ data: last });
  act(() => refresh.resolve({ data: first }));
  await waitFor(() => expect(result.current.isFetching).toBe(false));
});

it("joins the acknowledged edit's refetch when load-more uses cancelRefetch: false", async () => {
  const queryClient = createDashboardQueryClient();
  const initial = { ...asPage(serverDue).data, totalPages: 2 };
  get.mockResolvedValueOnce({ data: initial });
  const { result, wrapper } = dashboardFixture(undefined, false, queryClient);
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));

  const edit = startClientChange("edit", wrapper);
  await edit.started();
  await waitFor(() => expect(result.current.data?.pages[0].data[1].name).toBe("Confirmed edit"));

  const refresh = deferGet();
  edit.succeed();
  await waitFor(() => expect(edit.mutation().status).toBe("success"));
  expect(get).toHaveBeenCalledTimes(2);
  let loadMore!: ReturnType<typeof result.current.fetchNextPage>;
  act(() => { loadMore = result.current.fetchNextPage({ cancelRefetch: false }); });
  expect(get).toHaveBeenCalledTimes(2);
  expect(result.current.data?.pages[0].data[1].name).toBe("Confirmed edit");

  await act(async () => {
    refresh.resolve({ data: { ...asPage(newerDue).data, totalPages: 2 } });
    await loadMore;
  });
  await waitFor(() => expect(result.current.data?.pages[0].data[1].name).toBe("Newer server name"));
  expect(get.mock.calls.map(([, config]) => config?.params)).toEqual([
    { page: 1, limit: 50 }, { page: 1, limit: 50 },
  ]);
  expect(result.current.hasNextPage).toBe(true);
});

it("does not apply absent-ID operations or decrease counts below zero", async () => {
  const zeroCounts = { starting: 0, ending: 0, total: 0 };
  const queryClient = createDashboardQueryClient();
  const before = asInfinite({ ...serverDue, counts: zeroCounts });
  queryClient.setQueryData(dueKey, before);
  const { result, wrapper } = dashboardFixture(undefined, false, queryClient);
  const absent = renderHook(useDeleteClient, { wrapper });
  const absentRequest = deferDelete();
  act(() => absent.result.current.mutate(42));
  await waitFor(() => expect(pendingDelete).toHaveBeenNthCalledWith(1, "/clients/42"));
  expect(result.current.data).toBe(before);

  const present = renderHook(useDeleteClient, { wrapper });
  const presentRequest = deferDelete();
  act(() => present.result.current.mutate(2));
  await waitFor(() => expect(result.current.data?.pages[0].data.map(({ id }) => id)).toEqual([1, 3]));
  expect(result.current.data?.pages[0].counts).toEqual({ starting: 0, ending: 0, total: 0 });
  expect(result.current.data?.pages[0].total).toBe(0);
  expect(queryClient.getQueryData(dueKey)).toBe(before);

  const oldRefresh = deferGet();
  const newRefresh = deferGet();
  await act(async () => {
    absentRequest.reject(new Error("absent delete denied"));
    presentRequest.reject(new Error("present delete denied"));
  });
  await waitFor(() => expect(result.current.data).toBe(before));
  await act(async () => {
    oldRefresh.resolve(asPage({ ...serverDue, counts: zeroCounts }));
    newRefresh.resolve(asPage({ ...serverDue, counts: zeroCounts }));
  });
});

it.each(clientHookFamilies)("keeps a $family confirmed deletion hidden on the previous day's placeholder", async ({ useRemove }) => {
  const dashboard = dashboardFixture();
  const removal = renderHook(useRemove, { wrapper: dashboard.wrapper });
  const request = deferDelete();
  act(() => removal.result.current.mutate(2));
  await waitFor(() => expectClientTwoHidden(dashboard.result.current.data));
  const reconciliation = deferGet();
  act(() => request.resolve({ data: undefined }));
  await waitFor(() => expect(removal.result.current.status).toBe("success"));

  const next = rollOver(dashboard);
  expect(dashboard.result.current.isPlaceholderData).toBe(true);
  expectClientTwoHidden(dashboard.result.current.data);
  expect(dashboard.queryClient.getQueryData(dueKey)).toBe(serverPages);
  await act(async () => reconciliation.resolve(asPage(serverDue)));
  expectClientTwoHidden(dashboard.result.current.data);

  act(() => next.resolve(asPage({ ...deletedDue, asOf: nextDay })));
  await waitFor(() => expect(dashboard.result.current.isPlaceholderData).toBe(false));
  expectClientTwoHidden(dashboard.result.current.data);
});

it.each([
  { label: "the ID is absent", id: 42, dto: { name: "Unlisted client" } },
  { label: "the DTO is empty", id: 2, dto: {} },
  { label: "both fields are undefined", id: 2, dto: { name: undefined, type: undefined } },
  { label: "both fields match the server", id: 2, dto: { name: "둘째 고객", type: "standard" } },
])("keeps the cached reference when $label", async ({ id, dto }) => {
  const { result, wrapper, rerender } = dashboardFixture();
  const edit = renderHook(useUpdateClient, { wrapper });
  const request = deferPatch();
  act(() => edit.result.current.mutate({ id, dto }));
  await waitFor(() => expect(edit.result.current.status).toBe("pending"));
  rerender();
  expect(result.current.data).toBe(serverPages);
  act(() => request.reject(new Error("edit denied")));
  await waitFor(() => expect(edit.result.current.status).toBe("error"));
});
