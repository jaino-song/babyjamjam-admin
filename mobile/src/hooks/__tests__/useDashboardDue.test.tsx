import { act, renderHook, waitFor } from "@testing-library/react";
import { keepPreviousData, QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { onlineManager } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createContext, useContext, useLayoutEffect } from "react";

import { api } from "@/lib/api/client";
import { dashboardQueryKeys, fetchDashboardDue, patchClientInDashboardDue, removeClientFromDashboardDue, useDashboardDue } from "../useDashboardDue";
import { useCreateClient, useDeleteClient, useUpdateClient } from "../useClients";
import { useKoreaToday } from "../useKoreaToday";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), delete: jest.fn(), patch: jest.fn(), post: jest.fn() } }));
jest.mock("../useKoreaToday", () => ({ useKoreaToday: jest.fn() }));

const get = jest.mocked(api.get);
const koreaToday = jest.mocked(useKoreaToday);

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

const row1 = { id: 1, name: "첫 고객", due: { group: "starting", date: "2026-06-12", businessDaysLeft: 2 } };
const row2 = { id: 2, name: "둘째 고객", due: { group: "starting", date: "2026-06-10", businessDaysLeft: 0 } };
const row3 = { id: 3, name: "셋째 고객", due: { group: "ending", date: "2026-06-11", businessDaysLeft: 1 } };

const pageOne = { data: { ...summary, data: [row1], page: 1, limit: 100, total: 3, totalPages: 1 } };

function renderDue() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, ...renderHook(useDashboardDue, { wrapper }) };
}

beforeEach(() => {
  get.mockReset();
  koreaToday.mockReturnValue(new Date("2026-06-09T15:00:00Z"));
});

it("requests all three pages in order, keeping the first summary and first copy of each id", async () => {
  get
    .mockResolvedValueOnce({ data: { ...pageOne.data, totalPages: 3 } })
    .mockResolvedValueOnce({
      data: {
        ...pageOne.data,
        asOf: "2026-06-11",
        stats: { ...summary.stats, activeClients: 72 },
        counts: { starting: 5, ending: 5, total: 10 },
        page: 2,
        data: [{ ...row1, name: "중복 고객" }, row2],
        totalPages: 3,
      },
    })
    .mockResolvedValueOnce({ data: { ...pageOne.data, page: 3, data: [row3], totalPages: 3 } });

  const { result, queryClient } = renderDue();

  await waitFor(() => expect(result.current.data).toEqual({
    asOf: summary.asOf, stats: summary.stats, counts: summary.counts, rows: [row1, row2, row3],
  }));
  const signal = get.mock.calls[0]?.[1]?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(get.mock.calls).toEqual([
    ["/dashboard/due", { params: { page: 1, limit: 100 }, signal, transformRequest: [expect.any(Function)] }],
    ["/dashboard/due", { params: { page: 2, limit: 100 }, signal }],
    ["/dashboard/due", { params: { page: 3, limit: 100 }, signal }],
  ]);
  expect(dashboardQueryKeys.dueAll()).toEqual(["dashboard", "due"]);
  expect(queryClient.getQueryCache().findAll({ queryKey: dashboardQueryKeys.dueAll() }).map(({ queryKey }) => queryKey))
    .toEqual([["dashboard", "due", { day: "2026-06-10" }]]);
  expect(queryClient.getQueryCache().find({ queryKey: dashboardQueryKeys.due("2026-06-10") })?.options)
    .toMatchObject({ staleTime: 60_000 });
});

it("makes one request when the server returns zero pages", async () => {
  get.mockResolvedValueOnce({
    data: { ...pageOne.data, counts: { starting: 0, ending: 0, total: 0 }, data: [], total: 0, totalPages: 0 },
  });
  const { result } = renderDue();

  await waitFor(() => expect(result.current.data?.rows).toEqual([]));
  expect(get.mock.calls).toEqual([["/dashboard/due", { params: { page: 1, limit: 100 }, signal: expect.any(AbortSignal), transformRequest: [expect.any(Function)] }]]);
});

it("reports a page-two failure without publishing a partial result", async () => {
  const error = new Error("page two failed");
  get.mockResolvedValueOnce({ data: { ...pageOne.data, totalPages: 3 } }).mockRejectedValueOnce(error);
  const { result } = renderDue();

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error).toBe(error);
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(2);
});

it("does not request page three when cancelled after page one", async () => {
  const secondPage = { data: { ...pageOne.data, page: 2, data: [row2], totalPages: 3 } };
  let finishSecondPage = () => {};
  get
    .mockResolvedValueOnce({ data: { ...pageOne.data, totalPages: 3 } })
    .mockReturnValueOnce(new Promise<typeof pageOne>((resolve) => {
      finishSecondPage = () => resolve(secondPage);
    }))
    .mockResolvedValueOnce({ data: { ...pageOne.data, page: 3, data: [row3], totalPages: 3 } });
  const { queryClient } = renderDue();

  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await act(async () => {
    await queryClient.cancelQueries({ queryKey: ["dashboard", "due"] });
    finishSecondPage();
  });

  expect(get).toHaveBeenCalledTimes(2);
  expect(queryClient.getQueryData(dashboardQueryKeys.due("2026-06-10"))).toBeUndefined();
});

it("keeps the previous Korea day's rows while the new day's request is in flight", async () => {
  get.mockResolvedValueOnce(pageOne);
  const { result, rerender, queryClient } = renderDue();
  await waitFor(() => expect(result.current.data?.rows).toEqual([row1]));

  let resolveNewDay!: (response: typeof pageOne) => void;
  get.mockReturnValueOnce(new Promise((resolve) => { resolveNewDay = resolve; }));
  koreaToday.mockReturnValue(new Date("2026-06-10T15:00:00Z"));
  rerender();

  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(result.current.data?.rows).toEqual([row1]);
  expect(result.current.isFetching).toBe(true);
  expect(queryClient.getQueryState(dashboardQueryKeys.due("2026-06-11"))?.fetchStatus).toBe("fetching");

  act(() => resolveNewDay({ data: { ...pageOne.data, asOf: "2026-06-11", data: [row3] } }));
  await waitFor(() => expect(result.current.data).toMatchObject({ asOf: "2026-06-11", rows: [row3] }));
});

it("stops after 50 pages when the server reports more", async () => {
  get.mockResolvedValue({ data: { ...pageOne.data, totalPages: 99 } });
  const { result } = renderDue();

  await waitFor(() => expect(result.current.data?.rows).toEqual([row1]));
  expect(get).toHaveBeenCalledTimes(50);
  expect(get).toHaveBeenLastCalledWith("/dashboard/due", { params: { page: 50, limit: 100 }, signal: expect.any(AbortSignal) });
});

const clientWithType = { ...row2, type: "standard" };
const cachedDue = { ...summary, rows: [row1, clientWithType, row3] };

describe("removeClientFromDashboardDue", () => {
  it.each([
    { group: "starting", id: 2, remaining: [row1, row3], counts: { starting: 1, ending: 1, total: 2 } },
    { group: "ending", id: 3, remaining: [row1, clientWithType], counts: { starting: 2, ending: 0, total: 2 } },
  ])("removes a $group row and adjusts only its group and total counts", ({ id, remaining, counts }) => {
    const next = removeClientFromDashboardDue(cachedDue, id) as typeof cachedDue;

    expect(next).not.toBe(cachedDue);
    expect(next).toEqual({ ...cachedDue, counts, rows: remaining });
    expect(next.stats).toBe(cachedDue.stats);
    remaining.forEach((row, index) => expect(next.rows[index]).toBe(row));
    expect(cachedDue.counts).toEqual({ starting: 2, ending: 1, total: 3 });
    expect(cachedDue.rows).toEqual([row1, clientWithType, row3]);
  });

  it("does not lower either count below zero", () => {
    const zeroCounts = { starting: 0, ending: 0, total: 0 };
    const current = { ...cachedDue, counts: zeroCounts };

    expect(removeClientFromDashboardDue(current, 2)).toMatchObject({
      counts: zeroCounts,
      rows: [row1, row3],
    });
  });

  it("keeps the same cache reference when the id is absent", () => {
    expect(removeClientFromDashboardDue(cachedDue, 42)).toBe(cachedDue);
  });
});

describe("patchClientInDashboardDue", () => {
  it.each([
    { label: "name alone", patch: { name: "새 이름" }, name: "새 이름", type: "standard" },
    { label: "type alone", patch: { type: "premium" }, name: row2.name, type: "premium" },
    { label: "type set to null", patch: { type: null }, name: row2.name, type: null },
    { label: "name and type", patch: { name: "새 이름", type: "premium" }, name: "새 이름", type: "premium" },
    { label: "name with undefined type", patch: { name: "새 이름", type: undefined }, name: "새 이름", type: "standard" },
  ])("patches $label without changing due data", ({ patch, name, type }) => {
    const next = patchClientInDashboardDue(cachedDue, 2, patch) as typeof cachedDue;

    expect(next).not.toBe(cachedDue);
    expect(next).toEqual({ ...cachedDue, rows: [row1, { ...clientWithType, name, type }, row3] });
    expect(next.counts).toBe(cachedDue.counts);
    expect(next.stats).toBe(cachedDue.stats);
    expect(next.rows[0]).toBe(row1);
    expect(next.rows[1]?.due).toBe(clientWithType.due);
    expect(next.rows[2]).toBe(row3);
    expect(cachedDue.rows[1]).toBe(clientWithType);
  });

  it.each([
    { label: "the id is absent", id: 42, patch: { name: "새 이름" } },
    { label: "the patch is empty", id: 2, patch: {} },
    { label: "every patch value is undefined", id: 2, patch: { name: undefined, type: undefined } },
    { label: "the values are unchanged", id: 2, patch: { name: row2.name, type: "standard" } },
  ])("keeps the same cache reference when $label", ({ id, patch }) => {
    expect(patchClientInDashboardDue(cachedDue, id, patch)).toBe(cachedDue);
  });
});

it.each([
  { label: "undefined", current: undefined },
  { label: "null", current: null },
  { label: "an array", current: [clientWithType] },
  { label: "an object without rows", current: summary },
  { label: "an object without counts", current: { rows: cachedDue.rows } },
  { label: "an object with null counts", current: { ...cachedDue, counts: null } },
])("leaves $label untouched in either dashboard transform", ({ current }) => {
  expect(removeClientFromDashboardDue(current, 2)).toBe(current);
  expect(patchClientInDashboardDue(current, 2, { name: "새 이름" })).toBe(current);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const serverDue = { asOf: summary.asOf, stats: summary.stats, counts: summary.counts, rows: cachedDue.rows };
const dueKey = dashboardQueryKeys.due(summary.asOf);
const pendingDelete = jest.mocked(api.delete);
const pendingPatch = jest.mocked(api.patch);
type Displayed = ReturnType<typeof useDashboardDue>["data"];

function asPage(data: typeof serverDue) {
  return {
    data: {
      ...pageOne.data,
      asOf: data.asOf,
      stats: data.stats,
      counts: data.counts,
      data: data.rows,
      total: data.rows.length,
    },
  };
}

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
    const due = useDashboardDue();
    useLayoutEffect(() => {
      onDisplay?.(due.data);
    });
    return due;
  }, { wrapper });
}

function dashboardFixture(onDisplay?: (value: Displayed) => void, seed = true, queryClient = createDashboardQueryClient()) {
  if (seed) queryClient.setQueryData(dueKey, serverDue);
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
  expect(data?.rows.map((row) => row.id)).toEqual([1, 3]);
  expect(data?.counts).toEqual({ starting: 1, ending: 1, total: 2 });
}

describe("dashboard projection of pending client mutations", () => {
  beforeEach(() => {
    pendingDelete.mockReset();
    pendingPatch.mockReset();
  });

  it("hides a pending deletion through an existing refetch without cancelling or writing the cache", async () => {
    const { queryClient, result, wrapper, rerender } = dashboardFixture();
    const { result: mutation } = renderHook(useDeleteClient, { wrapper });
    const refresh = deferGet();
    act(() => { void result.current.refetch(); });
    expect(get).toHaveBeenCalledTimes(1);
    const signal = get.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    const request = deferDelete();

    act(() => mutation.current.mutate(2));
    await waitFor(() => expect(pendingDelete).toHaveBeenCalledWith("/clients/2"));
    expect(signal?.aborted).toBe(false);
    expect(get).toHaveBeenCalledTimes(1);
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);
    const projected = result.current.data;
    rerender();
    expect(result.current.data).toBe(projected);

    const fetched = { ...serverDue, stats: { ...serverDue.stats, activeClients: 42 } };
    act(() => refresh.resolve(asPage(fetched)));
    await waitFor(() => expect(result.current.data?.stats.activeClients).toBe(42));
    expect(queryClient.getQueryData(dueKey)).toEqual(fetched);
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
    await waitFor(() => expect(result.current.data?.rows[1]).toEqual(expected));
    if (dto.type === null) expect(result.current.data?.rows[1]?.type).toBeNull();
    expect(result.current.data?.rows[1]?.due).toBe(clientWithType.due);
    expect(result.current.data?.counts).toBe(serverDue.counts);
    expect(result.current.data?.stats).toBe(serverDue.stats);
    expect(result.current.data?.rows[0]).toBe(row1);
    expect(result.current.data?.rows[2]).toBe(row3);
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);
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
    expect(result.current.data).toBe(serverDue);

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
    await waitFor(() => expect(result.current.data?.rows[0]?.name).toBe("Edited name"));
    act(() => edit.reject(new Error("PATCH failed")));
    await waitFor(() => expect(result.current.data).toBe(serverDue));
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
    await waitFor(() => expect(result.current.data?.rows[1]).toMatchObject({ name: "First edit", type: null }));
    act(() => second.result.current.mutate({ id: 2, dto: { name: "Second edit" } }));
    await waitFor(() => expect(result.current.data?.rows[1]).toMatchObject({ name: "Second edit", type: null }));

    act(() => requestB.reject(new Error("second PATCH failed")));
    await waitFor(() => expect(result.current.data?.rows[1]).toMatchObject({ name: "First edit", type: null }));
    act(() => requestA.reject(new Error("first PATCH failed")));
    await waitFor(() => expect(result.current.data).toBe(serverDue));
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

    await waitFor(() => expect(result.current.data?.rows[0]?.name).toBe(changedOtherClient.name));
    expect(queryClient.getQueryData(dueKey)).toEqual(fetched);
    if (kind === "delete") {
      expectClientTwoHidden(result.current.data);
      expect(mutation.current.remove.isPending).toBe(true);
    } else {
      expect(result.current.data?.rows[1]?.name).toBe(editedName);
      expect(result.current.data?.counts).toEqual(fetched.counts);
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
    await waitFor(() => expect(result.current.data?.rows.map((row) => row.id)).toEqual([2, 3]));
    first.unmount();

    const second = renderHook(useDeleteClient, { wrapper });
    const requestB = deferDelete();
    act(() => second.result.current.mutate(2));
    await waitFor(() => expect(result.current.data?.rows.map((row) => row.id)).toEqual([3]));
    expect(result.current.data?.counts).toEqual({ starting: 0, ending: 1, total: 1 });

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

    await waitFor(() => expect(result.current.data).toBe(serverDue));
    expect(mutation.current.isError).toBe(true);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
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
    await waitFor(() => expect(result.current.data?.rows[1]).toMatchObject(dto));
    act(() => request.reject(new Error("PATCH failed")));

    await waitFor(() => expect(result.current.data).toBe(serverDue));
    expect(result.current.data?.rows[1]).toMatchObject({ name: row2.name, type: clientWithType.type });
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
      expect(value?.rows).toEqual(confirmed.rows);
      expect(value?.counts).toEqual(confirmed.counts);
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
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);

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
    const oldSignal = get.mock.calls[0]?.[1]?.signal;
    expect(oldSignal).toBeInstanceOf(AbortSignal);

    const request = deferDelete();
    displayed.length = 0;
    act(() => mutation.current.mutate(2));
    await waitFor(() => expect(pendingDelete).toHaveBeenCalledWith("/clients/2"));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(oldSignal?.aborted).toBe(false);
    act(() => request.resolve({ data: undefined }));
    await waitFor(() => expect(mutation.current.isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(2);
    expect(oldSignal?.aborted).toBe(true);

    const confirmed = { ...serverDue, rows: [row1, row3], counts: { starting: 1, ending: 1, total: 2 } };
    await act(async () => oldRefresh.resolve(asPage(serverDue)));
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);
    expectClientTwoHidden(result.current.data);

    act(() => newRefresh.resolve(asPage(confirmed)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expectClientTwoHidden(result.current.data);
    expect(result.current.data).toBe(queryClient.getQueryData(dueKey));
    displayed.forEach(expectClientTwoHidden);
  });
});

const nextDay = "2026-06-11";
const nextDueKey = dashboardQueryKeys.due(nextDay);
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
  koreaToday.mockReturnValue(new Date("2026-06-10T15:00:00Z"));
  dashboard.rerender();
  expect(get).toHaveBeenCalledTimes(callIndex + 1);
  const signal = get.mock.calls[callIndex]?.[1]?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  // The current key has no data of its own. Anything displayed is the previous day's placeholder.
  expect(dashboard.queryClient.getQueryState(nextDueKey)).toMatchObject({
    data: undefined, status: "pending", fetchStatus: "fetching",
  });
  expect(dashboard.result.current.isLoading).toBe(false);
  return { ...request, signal };
}

function expectProjection(value: Displayed, expected: typeof serverDue) {
  expect(value?.rows).toEqual(expected.rows);
  expect(value?.counts).toEqual(expected.counts);
}

describe("dashboard reconciliation without client cache writes", () => {
  beforeEach(() => {
    pendingDelete.mockReset();
    pendingPatch.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function advanceClock() {
    let now = Date.now();
    jest.spyOn(Date, "now").mockImplementation(() => ++now);
  }

  it("never replays an older name after the later edit succeeds and reconciles", async () => {
    const displayedNames: (string | undefined)[] = [];
    const { queryClient, result, wrapper } = dashboardFixture((value) => displayedNames.push(value?.rows[1]?.name));
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();
    const nameA = "First edit";
    const nameB = "Second edit";
    const reconciled = { ...serverDue, rows: [row1, { ...clientWithType, name: nameB }, row3] };

    act(() => first.result.current.mutate({ id: 2, dto: { name: nameA } }));
    await waitFor(() => expect(result.current.data?.rows[1]?.name).toBe(nameA));
    act(() => second.result.current.mutate({ id: 2, dto: { name: nameB } }));
    await waitFor(() => expect(result.current.data?.rows[1]?.name).toBe(nameB));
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
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);
    expect(first.result.current.isPending).toBe(true);
    expect(result.current.data?.rows[1]?.name).toBe(nameB);

    act(() => refreshB.resolve(asPage(reconciled)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(first.result.current.isPending).toBe(true);
    const afterRefreshB = result.current.data;
    expect(afterRefreshB?.rows[1]?.name).toBe(nameB);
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
    const { queryClient, result, wrapper } = dashboardFixture((value) => displayedNames.push(value?.rows[1]?.name));
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();
    const nameA = "Pending client two";
    const nameB = "Confirmed client one";
    const reconciled = { ...serverDue, rows: [{ ...row1, name: nameB }, clientWithType, row3] };

    act(() => first.result.current.mutate({ id: 2, dto: { name: nameA } }));
    await waitFor(() => expect(result.current.data?.rows[1]?.name).toBe(nameA));
    act(() => second.result.current.mutate({ id: 1, dto: { name: nameB } }));
    await waitFor(() => expect(result.current.data?.rows[0]?.name).toBe(nameB));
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
    expect(queryClient.getQueryData(dueKey)).toEqual(reconciled);
    expect(first.result.current.isPending).toBe(true);
    expect(new Set(displayedNames.slice(firstAcknowledgedRender))).toEqual(new Set([nameA]));

    act(() => requestA.reject(new Error("first PATCH failed")));
    await waitFor(() => expectProjection(result.current.data, reconciled));
  });

  it("keeps a later acknowledged null type over an older pending type through reconciliation", async () => {
    const displayedTypes: (string | null | undefined)[] = [];
    const { queryClient, result, wrapper } = dashboardFixture((value) => displayedTypes.push(value?.rows[1]?.type));
    const first = renderHook(useUpdateClient, { wrapper });
    const second = renderHook(useUpdateClient, { wrapper });
    const requestA = deferPatch();
    const requestB = deferPatch();
    const reconciled = { ...serverDue, rows: [row1, { ...clientWithType, type: null }, row3] };

    act(() => first.result.current.mutate({ id: 2, dto: { type: "premium" } }));
    await waitFor(() => expect(result.current.data?.rows[1]?.type).toBe("premium"));
    act(() => second.result.current.mutate({ id: 2, dto: { type: null } }));
    await waitFor(() => expect(result.current.data?.rows[1]?.type).toBeNull());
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
    expect(queryClient.getQueryData(dueKey)).toEqual(reconciled);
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
    await waitFor(() => expect(result.current.data?.rows[1]).toMatchObject(dtoA));
    act(() => second.result.current.mutate({ id: 2, dto: dtoB }));
    await waitFor(() => expect(result.current.data?.rows[1]).toMatchObject({ ...dtoB, type: dtoA.type }));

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
    expect(result.current.data?.rows[1]).toMatchObject({ ...dtoB, type: dtoA.type });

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
    await waitFor(() => expect(result.current.data?.rows[1]?.name).toBe(nameA));
    act(() => second.result.current.mutate({ id: 2, dto: { name: nameB } }));
    await waitFor(() => expect(result.current.data?.rows[1]?.name).toBe(nameB));

    act(() => requestB.reject(new Error("second PATCH failed")));
    await waitFor(() => {
      expect(second.result.current.isError).toBe(true);
      expect(result.current.data?.rows[1]?.name).toBe(nameA);
    });
    expect(first.result.current.isPending).toBe(true);

    act(() => requestA.reject(new Error("first PATCH failed")));
    await waitFor(() => expect(result.current.data).toBe(serverDue));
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
    await waitFor(() => expect(result.current.data?.rows[1].type).toBe(newerRow.type));
    expect(change.mutation().isPending).toBe(true);
    expect(result.current.data?.rows[1].name).toBe(editedName);
    const fetched = queryClient.getQueryData<typeof serverDue>(dueKey);
    const fetchedAt = queryClient.getQueryState(dueKey)?.dataUpdatedAt;
    expect(fetched?.rows[1]).toBe(newerRow);

    const reconcile = deferGet();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(dueKey)).toBe(fetched);
    expect(queryClient.getQueryData<typeof serverDue>(dueKey)?.rows[1]).toBe(newerRow);
    rerender();
    expect(result.current.data?.rows[1]).toMatchObject({ name: editedName, type: newerRow.type });

    act(() => reconcile.resolve(asPage(newer)));
    await waitFor(() => expect(result.current.data?.rows[1]).toBe(newerRow));
    expect(queryClient.getQueryState(dueKey)?.dataUpdatedAt).toBe(fetchedAt);
  });

  it("shows the reconciled name when the GET lands before the first success render", async () => {
    const displayedNames: (string | undefined)[] = [];
    const nameOfClientTwo = (value: Displayed) => value?.rows.find(({ id }) => id === clientWithType.id)?.name;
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
    await waitFor(() => expect(result.current.data?.stats).toEqual(stale.stats));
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
    queryClient.setQueryData(dueKey, serverDue);
    const wrapper = dashboardWrapper(queryClient);
    const change = startClientChange(kind, wrapper);
    await change.started();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);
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
    expect(result.current.data).toEqual(confirmed);
  });

  it("keeps a confirmed delete projected after its mutation is removed and a GET still returns the row", async () => {
    const queryClient = createDashboardQueryClient();
    queryClient.setQueryData(dueKey, serverDue);
    const wrapper = dashboardWrapper(queryClient);
    const change = startClientChange("delete", wrapper);
    await change.started();
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);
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
    await waitFor(() => expect(result.current.data?.stats).toEqual(stale.stats));
    expect(queryClient.getQueryData(dueKey)).toEqual(stale);
    expectClientTwoHidden(result.current.data);

    unmount();
    queryClient.removeQueries({ queryKey: dashboardQueryKeys.dueAll() });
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
    await queryClient.prefetchQuery({ queryKey: dueKey, queryFn: fetchDashboardDue });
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
    await waitFor(() => expect(result.current.data?.rows[0]).toEqual(editedFirst));
    const editRefresh = deferGet();
    edit.succeed();
    await waitFor(() => expect(edit.mutation().isSuccess).toBe(true));
    rerender();
    expect(result.current.data?.rows[0]).toEqual(editedFirst);

    displayed.length = 0;
    const remove = startClientChange("delete", wrapper);
    const confirmed = { ...deletedDue, rows: [editedFirst, row3] };
    await remove.started();
    await waitFor(() => expectProjection(result.current.data, confirmed));
    const deleteRefresh = deferGet();
    remove.succeed();
    await waitFor(() => expect(remove.mutation().isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    rerender();
    expectProjection(result.current.data, confirmed);
    displayed.forEach((value) => expectProjection(value, confirmed));
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);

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
  const request = deferred<typeof serverDue>();
  queryClient.setQueryData(dueKey, serverDue);
  const options = { queryFn: () => request.promise, staleTime: Infinity, placeholderData: keepPreviousData };
  const observer = new QueryObserver(queryClient, { ...options, queryKey: dueKey });
  const unsubscribe = observer.subscribe(() => {});
  try {
    expect(observer.getCurrentResult().data).toBe(serverDue);
    observer.setOptions({ ...options, queryKey: nextDueKey });
    expect(observer.getCurrentResult().isPlaceholderData).toBe(true);
    const placeholder = observer.getCurrentResult().data;
    expect(placeholder).toBe(serverDue);

    queryClient.setQueryData(dueKey, editedDue);
    observer.updateResult();
    expect(queryClient.getQueryData(dueKey)).toEqual(editedDue);
    expect(observer.getCurrentResult().isPlaceholderData).toBe(true);
    expect(observer.getCurrentResult().data).toBe(placeholder);

    const fetched = { ...editedDue, asOf: nextDay };
    request.resolve(fetched);
    await waitFor(() => {
      expect(observer.getCurrentResult().isPlaceholderData).toBe(false);
      expect(observer.getCurrentResult().data).toEqual(fetched);
    });
  } finally {
    unsubscribe();
  }
});

describe("dashboard projection during the first load and day change", () => {
  beforeEach(() => {
    pendingDelete.mockReset();
    pendingPatch.mockReset();
  });

  it.each(clientChanges)("does not cancel or empty the first load during a pending %s", async (kind) => {
    const initial = deferGet();
    const { queryClient, result, wrapper } = dashboardFixture(undefined, false);
    expect(get).toHaveBeenCalledTimes(1);
    const signal = get.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);

    const change = startClientChange(kind, wrapper);
    await change.started();
    expect(change.mutation().isPending).toBe(true);
    expect(queryClient.getQueryState(dueKey)?.fetchStatus).toBe("fetching");
    expect(result.current.isLoading).toBe(true);
    expect(result.current.data).toBeUndefined();
    expect(signal?.aborted).toBe(false);

    const confirmed = kind === "delete" ? deletedDue : editedDue;
    act(() => initial.resolve(asPage(serverDue)));
    await waitFor(() => expectProjection(result.current.data, confirmed));
    expect(queryClient.getQueryData(dueKey)).toEqual(serverDue);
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
    expect(result.current.data).toBe(serverDue);

    const change = startClientChange(kind, wrapper);
    await change.started();
    const confirmed = kind === "delete" ? deletedDue : editedDue;
    await waitFor(() => expectProjection(result.current.data, confirmed));
    expect(change.mutation().isPending).toBe(true);
    expect(queryClient.getQueryState(nextDueKey)?.fetchStatus).toBe("fetching");
    expect(newDayRequest.signal?.aborted).toBe(false);
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);

    displayed.length = 0;
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    rerender();
    expect(displayed.length).toBeGreaterThan(0);
    displayed.forEach((value) => {
      expect(value?.asOf).toBe(summary.asOf);
      expectProjection(value, confirmed);
    });
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);
    expect(queryClient.getQueryState(nextDueKey)).toMatchObject({ data: undefined, fetchStatus: "fetching" });
    expect(get).toHaveBeenCalledTimes(1);
    expect(newDayRequest.signal?.aborted).toBe(false);

    const fetched = { ...confirmed, asOf: nextDay, stats: { ...confirmed.stats, activeClients: 42 } };
    get.mockResolvedValueOnce(asPage(fetched));
    act(() => newDayRequest.resolve(asPage(fetched)));
    await waitFor(() => expect(result.current.data).toEqual(fetched));
    expect(result.current.data).toBe(queryClient.getQueryData(nextDueKey));
    for (const value of displayed) {
      if (value?.asOf === nextDay) expect(value).toEqual(fetched);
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
    expect(dashboard.result.current.data).toBe(serverDue);

    const fetched = { ...serverDue, asOf: nextDay };
    get.mockResolvedValueOnce(asPage(fetched));
    act(() => newDayRequest.resolve(asPage(fetched)));
    await waitFor(() => expect(dashboard.result.current.data).toEqual(fetched));
  });

  async function settleDayOneEdit(dashboard: DashboardFixture) {
    const change = startClientChange("edit", dashboard.wrapper);
    await change.started();
    get.mockResolvedValueOnce(asPage(editedDue));
    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    await waitFor(() => expect(dashboard.result.current.isFetching).toBe(false));
    expect(dashboard.result.current.data).toEqual(editedDue);
    return change;
  }

  async function refetchNewerName(dashboard: DashboardFixture, asOf = summary.asOf) {
    const newer = { ...newerDue, asOf };
    get.mockResolvedValueOnce(asPage(newer));
    await act(async () => { await dashboard.result.current.refetch(); });
    dashboard.rerender();
    expect(dashboard.queryClient.getQueryData(dashboardQueryKeys.due(asOf))).toEqual(newer);
    expect(dashboard.result.current.data).toEqual(newer);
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
    get.mockResolvedValueOnce(asPage(reconciled));
    act(() => newDayRequest.resolve(asPage(reconciled)));
    await waitFor(() => expect(dashboard.result.current.data).toEqual(reconciled));
    await refetchNewerName(dashboard, nextDay);
  });

  it("does not replay an edit from an earlier placeholder period at the next rollover", async () => {
    const dashboard = dashboardFixture();
    const { queryClient, result, rerender, wrapper } = dashboard;
    const dayTwoRequest = rollOver(dashboard);
    const change = startClientChange("edit", wrapper);
    const displayedName = () => result.current.data?.rows.find(({ id }) => id === clientWithType.id)?.name;

    await change.started();
    await waitFor(() => expect(displayedName()).toBe(editedName));
    expect(change.mutation().isPending).toBe(true);
    expect(result.current.data?.asOf).toBe(summary.asOf);

    change.succeed();
    await waitFor(() => expect(change.mutation().isSuccess).toBe(true));
    rerender();
    expect(displayedName()).toBe(editedName);
    expect(result.current.data?.asOf).toBe(summary.asOf);

    const reconciled = { ...editedDue, asOf: nextDay };
    get.mockResolvedValueOnce(asPage(reconciled));
    act(() => dayTwoRequest.resolve(asPage(reconciled)));
    await waitFor(() => expect(result.current.data?.asOf).toBe(nextDay));
    expect(displayedName()).toBe(editedName);

    const newer = await refetchNewerName(dashboard, nextDay);

    const dayThree = "2026-06-12";
    deferGet();
    koreaToday.mockReturnValue(new Date("2026-06-11T15:00:00Z"));
    rerender();
    expect(get).toHaveBeenCalledTimes(4);
    expect(queryClient.getQueryState(dashboardQueryKeys.due(dayThree))).toMatchObject({
      data: undefined, status: "pending", fetchStatus: "fetching",
    });
    expect(change.mutation().isSuccess).toBe(true);
    expect(result.current.data?.asOf).toBe(nextDay);
    expect(displayedName()).toBe(newer.rows.find(({ id }) => id === clientWithType.id)?.name);
  });

  it("does not replay an old succeeded edit over newer previous-day data at rollover", async () => {
    const dashboard = dashboardFixture();
    const oldEdit = await settleDayOneEdit(dashboard);
    const newer = await refetchNewerName(dashboard);

    const newDayRequest = rollOver(dashboard);
    expect(oldEdit.mutation().isSuccess).toBe(true);
    expect(dashboard.result.current.data).toEqual(newer);

    const fetched = { ...newer, asOf: nextDay };
    act(() => newDayRequest.resolve(asPage(fetched)));
    await waitFor(() => expect(dashboard.result.current.data).toEqual(fetched));
  });
});

describe("client writes during a first dashboard request", () => {
  const dayThree = "2026-06-12";
  const nameOnDashboard = (data: Displayed) => data?.rows.find(({ id }) => id === 2)?.name;
  const post = jest.mocked(api.post);

  beforeEach(() => {
    pendingDelete.mockReset();
    pendingPatch.mockReset();
    post.mockReset();
  });

  async function saveRename(wrapper: DashboardFixture["wrapper"]) {
    const { result } = renderHook(useUpdateClient, { wrapper });
    const patch = deferPatch();
    const input = { id: 2, dto: { name: "Confirmed edit" } };
    const saved = result.current.mutateAsync(input);
    await waitFor(() => expect(pendingPatch).toHaveBeenCalledWith("/clients/2", input.dto));
    await act(async () => {
      patch.resolve({ data: { id: 2 } });
      await saved;
    });
  }

  it("keeps the saved name through the first load until a second request lands", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    expect(get).toHaveBeenCalledTimes(1);

    await saveRename(wrapper);
    expect(result.current.data).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage(serverDue)));
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Confirmed edit"));
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage(newerDue)));
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Newer server name"));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("keeps the saved name through rollover and the new day's first response", async () => {
    const dashboard = dashboardFixture();
    const { result, wrapper } = dashboard;
    const first = rollOver(dashboard);

    await saveRename(wrapper);
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Confirmed edit"));
    expect(result.current.data?.asOf).toBe(summary.asOf);
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage({ ...serverDue, asOf: nextDay })));
    await waitFor(() => expect(result.current.data?.asOf).toBe(nextDay));
    expect(nameOnDashboard(result.current.data)).toBe("Confirmed edit");
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage({ ...newerDue, asOf: nextDay })));
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Newer server name"));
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
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Newer server name"));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("hides a confirmed deletion in the first response and requests a second", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    const { result: removal } = renderHook(useDeleteClient, { wrapper });
    const request = deferDelete();

    await act(async () => {
      const deleted = removal.current.mutateAsync(2);
      request.resolve({ data: undefined });
      await deleted;
    });
    expect(pendingDelete).toHaveBeenCalledWith("/clients/2");
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage(serverDue)));
    await waitFor(() => expectClientTwoHidden(result.current.data));
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage(deletedDue)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("shows a created client when the second request lands", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    const { result: creation } = renderHook(useCreateClient, { wrapper });
    const input = {
      name: "New client", primaryEmployeeId: null, careCenter: false, voucherClient: false, breastPump: false,
    };
    const newClient = { ...row1, id: 4, name: "New client" };
    post.mockResolvedValueOnce({ data: newClient });

    await act(async () => { await creation.current.mutateAsync(input); });
    expect(post).toHaveBeenCalledWith("/clients", input);
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage(serverDue)));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));

    act(() => second.resolve(asPage({
      ...serverDue,
      rows: [row1, clientWithType, row3, newClient],
      counts: { starting: 3, ending: 1, total: 4 },
    })));
    await waitFor(() => expect(result.current.data?.rows.map(({ id }) => id)).toEqual([1, 2, 3, 4]));
    expect(result.current.data?.rows.find(({ id }) => id === 4)?.name).toBe("New client");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("uses the server name on remount when the dashboard unmounted before the save", async () => {
    const first = deferGet();
    const queryClient = createDashboardQueryClient();
    const wrapper = dashboardWrapper(queryClient);
    const dashboard = mountDashboard(wrapper);
    expect(get).toHaveBeenCalledTimes(1);
    const signal = get.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);

    dashboard.unmount();
    expect(signal?.aborted).toBe(true);
    expect(queryClient.getQueryState(dueKey)).toMatchObject({
      data: undefined, fetchStatus: "idle", dataUpdateCount: 0,
    });
    await saveRename(wrapper);
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    const remounted = mountDashboard(wrapper);
    expect(get).toHaveBeenCalledTimes(2);
    act(() => second.resolve(asPage(newerDue)));
    await waitFor(() => expect(nameOnDashboard(remounted.result.current.data)).toBe("Newer server name"));
    await act(async () => { first.resolve(asPage(serverDue)); });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("uses the server name on remount when the first request was cancelled after the save", async () => {
    const first = deferGet();
    const wrapper = dashboardWrapper(createDashboardQueryClient());
    const dashboard = mountDashboard(wrapper);
    await saveRename(wrapper);
    expect(get).toHaveBeenCalledTimes(1);
    const signal = get.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);

    dashboard.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {});
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    const remounted = mountDashboard(wrapper);
    expect(get).toHaveBeenCalledTimes(2);
    act(() => second.resolve(asPage(newerDue)));
    await waitFor(() => expect(nameOnDashboard(remounted.result.current.data)).toBe("Newer server name"));

    await act(async () => { first.resolve(asPage(serverDue)); });
    expect(nameOnDashboard(remounted.result.current.data)).toBe("Newer server name");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("does not refetch the abandoned day when the day changes again after the save", async () => {
    const dashboard = dashboardFixture();
    const { result, rerender, wrapper } = dashboard;
    const first = rollOver(dashboard);
    await saveRename(wrapper);
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Confirmed edit"));
    expect(get).toHaveBeenCalledTimes(1);

    const next = deferGet();
    koreaToday.mockReturnValue(new Date("2026-06-11T15:00:00Z"));
    rerender();
    await act(async () => {});
    expect(first.signal?.aborted).toBe(true);
    expect(get).toHaveBeenCalledTimes(2);

    act(() => next.resolve(asPage({ ...newerDue, asOf: dayThree })));
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Newer server name"));
    expect(result.current.data?.asOf).toBe(dayThree);
    await act(async () => { first.resolve(asPage({ ...serverDue, asOf: nextDay })); });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("keeps the saved name on first display after an unobserved shell prefetch", async () => {
    const first = deferGet();
    const queryClient = createDashboardQueryClient();
    const wrapper = dashboardWrapper(queryClient);
    void queryClient.prefetchQuery({ queryKey: dueKey, queryFn: fetchDashboardDue, staleTime: 60_000 });
    expect(get).toHaveBeenCalledTimes(1);

    await saveRename(wrapper);
    first.resolve(asPage(serverDue));
    await act(async () => {});
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    const displayed: Displayed[] = [];
    const { result } = mountDashboard(wrapper, (data) => displayed.push(data));
    expect(nameOnDashboard(displayed[0])).toBe("Confirmed edit");
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage(newerDue)));
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Newer server name"));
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

  it("displays the first-load retry issued after the save even when the follow-up fails", async () => {
    const first = deferGet();
    const displayed: Displayed[] = [];
    const queryClient = createRetryQueryClient();
    const { result, wrapper } = dashboardFixture((data) => displayed.push(data), false, queryClient);
    expect(get).toHaveBeenCalledTimes(1);
    await saveRename(wrapper);
    expect(get).toHaveBeenCalledTimes(1);

    const retry = deferGet();
    act(() => first.reject(new Error("retryable")));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    get.mockRejectedValueOnce(new Error("follow-up failed"));
    act(() => retry.resolve(asPage(newerDue)));

    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(displayed.some((data) => data?.rows.length)).toBe(true));
    expect(nameOnDashboard(displayed.find((data) => data?.rows.length))).toBe("Newer server name");

    await waitFor(() => expect(queryClient.getQueryState(dueKey)?.fetchStatus).toBe("idle"));
    await waitFor(() => expect(result.current.error?.message).toBe("follow-up failed"));
    expect(nameOnDashboard(result.current.data)).toBe("Newer server name");
    expect(displayed.map(nameOnDashboard)).not.toContain("Confirmed edit");
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("keeps the edited placeholder but displays the new day's retry issued after the save", async () => {
    const displayed: Displayed[] = [];
    const dashboard = dashboardFixture((data) => displayed.push(data), true, createRetryQueryClient());
    const { result, wrapper } = dashboard;
    expect(result.current.data?.asOf).toBe(summary.asOf);
    expect(get).not.toHaveBeenCalled();
    const first = rollOver(dashboard);
    await saveRename(wrapper);
    await waitFor(() => expect(nameOnDashboard(result.current.data)).toBe("Confirmed edit"));
    expect(result.current.data?.asOf).toBe(summary.asOf);
    expect(result.current).not.toHaveProperty("isPlaceholderData");
    expect(get).toHaveBeenCalledTimes(1);

    const retry = deferGet();
    act(() => first.reject(new Error("retryable")));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    const followUp = deferGet();
    const newDayDue = { ...newerDue, asOf: nextDay };
    act(() => retry.resolve(asPage(newDayDue)));

    await waitFor(() => expect(result.current.data?.asOf).toBe(nextDay));
    expect(nameOnDashboard(displayed.find((data) => data?.asOf === nextDay))).toBe("Newer server name");
    expect(get).toHaveBeenCalledTimes(3);

    act(() => followUp.resolve(asPage(newDayDue)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(nameOnDashboard(result.current.data)).toBe("Newer server name");
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("displays the first request from a cold query that was paused at the save", async () => {
    onlineManager.setOnline(false);
    try {
      const queryClient = createDashboardQueryClient();
      const wrapper = dashboardWrapper(queryClient);
      const { result: mutation } = renderHook(useUpdateClient, { wrapper });
      const patch = deferPatch();
      const input = { id: 2, dto: { name: "Confirmed edit" } };
      let saved: Promise<unknown> | undefined;
      act(() => {
        onlineManager.setOnline(true);
        saved = mutation.current.mutateAsync(input);
      });
      await waitFor(() => expect(pendingPatch).toHaveBeenCalledWith("/clients/2", input.dto));
      act(() => onlineManager.setOnline(false));

      const first = deferGet();
      const followUp = deferGet();
      const displayed: Displayed[] = [];
      const { result } = mountDashboard(wrapper, (data) => displayed.push(data));
      expect(get).not.toHaveBeenCalled();
      expect(queryClient.getQueryState(dueKey)?.fetchStatus).toBe("paused");

      expect(saved).toBeDefined();
      await act(async () => {
        patch.resolve({ data: { id: 2 } });
        await saved;
      });
      expect(get).not.toHaveBeenCalled();

      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
      act(() => first.resolve(asPage(newerDue)));
      await waitFor(() => expect(displayed.some((data) => data?.rows.length)).toBe(true));
      expect(nameOnDashboard(displayed.find((data) => data?.rows.length))).toBe("Newer server name");
      expect(get).toHaveBeenCalledTimes(2);

      act(() => followUp.resolve(asPage(newerDue)));
      await waitFor(() => expect(result.current.isFetching).toBe(false));
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("displays the unobserved shell prefetch retry issued after the save on first mount", async () => {
    const first = deferGet();
    const queryClient = createRetryQueryClient();
    const wrapper = dashboardWrapper(queryClient);
    void queryClient.prefetchQuery({ queryKey: dueKey, queryFn: fetchDashboardDue, staleTime: 60_000 });
    expect(get).toHaveBeenCalledTimes(1);
    await saveRename(wrapper);
    expect(get).toHaveBeenCalledTimes(1);

    const retry = deferGet();
    act(() => first.reject(new Error("retryable")));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await act(async () => { retry.resolve(asPage(newerDue)); });
    expect(queryClient.getQueryState(dueKey)?.fetchStatus).toBe("idle");
    expect(get).toHaveBeenCalledTimes(2);

    const followUp = deferGet();
    const displayed: Displayed[] = [];
    const { result } = mountDashboard(wrapper, (data) => displayed.push(data));
    expect(nameOnDashboard(displayed[0])).toBe("Newer server name");
    expect(get).toHaveBeenCalledTimes(3);

    act(() => followUp.resolve(asPage(newerDue)));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
  });
});

describe("multiple client writes during a first dashboard request", () => {
  const reconciled = {
    ...serverDue,
    rows: [{ ...row1, name: "First server name" }, { ...clientWithType, name: "Second server name" }, row3],
  };
  const names = (data: Displayed) => data?.rows.map(({ id, name }) => [id, name]);

  beforeEach(() => {
    pendingDelete.mockReset();
    pendingPatch.mockReset();
  });

  async function saveName(wrapper: DashboardFixture["wrapper"], id: number, name: string) {
    const { result } = renderHook(useUpdateClient, { wrapper });
    const patch = deferPatch();
    const input = { id, dto: { name } };
    const saved = result.current.mutateAsync(input);
    await waitFor(() => expect(pendingPatch).toHaveBeenCalledWith(`/clients/${id}`, input.dto));
    await act(async () => {
      patch.resolve({ data: { id } });
      await saved;
    });
  }

  it("reconciles two saves from one cold load with one follow-up", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    await saveName(wrapper, 1, "First edit");
    await saveName(wrapper, 2, "Second edit");
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage(serverDue)));
    await waitFor(() => expect(names(result.current.data)).toEqual([[1, "First edit"], [2, "Second edit"], [3, row3.name]]));
    expect(get).toHaveBeenCalledTimes(2);

    act(() => second.resolve(asPage(reconciled)));
    await waitFor(() => expect(names(result.current.data)).toEqual([[1, "First server name"], [2, "Second server name"], [3, row3.name]]));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("does not abort or discard the follow-up when an extra request would fail", async () => {
    const first = deferGet();
    const { queryClient, result, wrapper } = dashboardFixture(undefined, false);
    await saveName(wrapper, 1, "First edit");
    await saveName(wrapper, 2, "Second edit");
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    get.mockRejectedValueOnce(new Error("third request failed"));
    act(() => first.resolve(asPage(serverDue)));
    await waitFor(() => expect(names(result.current.data)).toEqual([[1, "First edit"], [2, "Second edit"], [3, row3.name]]));
    expect(get).toHaveBeenCalledTimes(2);
    const signal = get.mock.calls[1]?.[1]?.signal;

    act(() => second.resolve(asPage(reconciled)));
    await waitFor(() => expect(names(result.current.data)).toEqual([[1, "First server name"], [2, "Second server name"], [3, row3.name]]));
    expect(queryClient.getQueryState(dueKey)?.status).toBe("success");
    expect(result.current.isError).toBe(false);
    expect(get).toHaveBeenCalledTimes(2);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
  });

  it("reconciles a delete and an edit from one cold load with one follow-up", async () => {
    const first = deferGet();
    const { result, wrapper } = dashboardFixture(undefined, false);
    const removal = startClientChange("delete", wrapper, 3);
    await removal.started();
    expect(pendingDelete).toHaveBeenCalledWith("/clients/3");
    removal.succeed();
    await waitFor(() => expect(removal.mutation().isSuccess).toBe(true));
    await saveName(wrapper, 1, "First edit");
    expect(get).toHaveBeenCalledTimes(1);

    const second = deferGet();
    act(() => first.resolve(asPage(serverDue)));
    await waitFor(() => expect(names(result.current.data)).toEqual([[1, "First edit"], [2, clientWithType.name]]));
    expect(result.current.data?.counts).toEqual({ starting: 2, ending: 0, total: 2 });
    expect(get).toHaveBeenCalledTimes(2);

    const confirmed = {
      ...serverDue,
      rows: [{ ...row1, name: "First server name" }, clientWithType],
      counts: { starting: 2, ending: 0, total: 2 },
    };
    act(() => second.resolve(asPage(confirmed)));
    await waitFor(() => expect(result.current.data).toEqual(confirmed));
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe("dashboard snapshot identity at acknowledgement", () => {
  const reconciledRow = { ...clientWithType, name: newerDue.rows[1].name, type: "premium" };
  const reconciledDue = {
    ...newerDue,
    rows: [row1, reconciledRow, row3],
  };

  beforeEach(() => {
    pendingPatch.mockReset();
  });

  it("does not apply an unseen edit over its completed reconciliation GET on the same clock tick", async () => {
    const wallClock = jest.spyOn(Date, "now").mockReturnValue(Date.now());
    const client = createDashboardQueryClient();
    client.setQueryData(dueKey, serverDue);
    const wrapper = dashboardWrapper(client);
    const observer = new QueryObserver(client, {
      queryKey: dueKey, queryFn: fetchDashboardDue, staleTime: 60_000,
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
      await waitFor(() => expect(client.getQueryData(dueKey)).toEqual(reconciledDue));
      expect(get).toHaveBeenCalledTimes(1);
      const [edit] = client.getMutationCache().getAll();
      expect(edit.state.status).toBe("success");
      expect(client.getQueryState(dueKey)).toMatchObject({
        dataUpdatedAt: edit.state.submittedAt, dataUpdateCount: 2, fetchStatus: "idle",
      });
      const dashboard = renderHook(useDashboardDue, { wrapper });
      expect(dashboard.result.current.isFetching).toBe(false);
      expect(dashboard.result.current.data?.rows[1]?.name).toBe(reconciledRow.name);
    } finally {
      stop();
      wallClock.mockRestore();
    }
  });

  it("shows a reconciliation GET inside the first placeholder render when the GET beat the rollover", async () => {
    const client = createDashboardQueryClient();
    client.setQueryData(dueKey, serverDue);
    const wrapper = dashboardWrapper(client);
    const request = deferPatch();
    const reconcile = deferred<ReturnType<typeof asPage>>();
    const nextDayRequest = deferred<ReturnType<typeof asPage>>();
    const dashboard = renderHook(useDashboardDue, { wrapper });
    const mutation = renderHook(useUpdateClient, { wrapper });
    get.mockReturnValueOnce(reconcile.promise).mockReturnValueOnce(nextDayRequest.promise);
    let done!: Promise<unknown>;
    act(() => { done = mutation.result.current.mutateAsync({ id: 2, dto: { name: editedName } }); });
    await waitFor(() => expect(dashboard.result.current.data?.rows[1]?.name).toBe(editedName));
    expect(client.getQueryState(dueKey)?.dataUpdateCount).toBe(1);
    await act(async () => {
      request.resolve({ data: { id: 2 } });
      await done;
    });
    await waitFor(() => expect(mutation.result.current.isSuccess).toBe(true));
    expect(dashboard.result.current.data?.rows[1]?.name).toBe(editedName);
    const watch = deferred<void>();
    const stop = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.query.state.dataUpdateCount === 2) watch.resolve();
    });
    try {
      await act(async () => {
        reconcile.resolve(asPage(reconciledDue));
        await watch.promise;
        expect(client.getQueryData(dueKey)).toEqual(reconciledDue);
        // Roll over before TanStack delivers the old query's landing notification to React.
        koreaToday.mockReturnValue(new Date(nextDay + "T03:00:00Z"));
        dashboard.rerender();
      });
      expect(client.getQueryState(nextDueKey)?.fetchStatus).toBe("fetching");
      expect(client.getQueryData(nextDueKey)).toBeUndefined();
      // The placeholder got the reconciled snapshot. The type exists only on that snapshot.
      expect(dashboard.result.current.data?.rows[1]?.type).toBe(reconciledRow.type);
      expect(dashboard.result.current.data?.rows[1]?.name).toBe(reconciledRow.name);
    } finally {
      stop();
    }
  });

  it("keeps an acknowledged edit at rollover when only a pre-commit GET replaced the underlying snapshot", async () => {
    const client = createDashboardQueryClient();
    client.setQueryData(dueKey, serverDue);
    const wrapper = dashboardWrapper(client);
    const request = deferPatch();
    const beforeCommit = deferred<ReturnType<typeof asPage>>();
    const nextDayRequest = deferred<ReturnType<typeof asPage>>();
    const unusedReconcile = deferred<ReturnType<typeof asPage>>();
    const renamingOtherClient = { ...row3, name: "Other client's new value" };
    const dashboard = renderHook(useDashboardDue, { wrapper });
    const mutation = renderHook(useUpdateClient, { wrapper });
    get.mockReturnValueOnce(beforeCommit.promise).mockReturnValueOnce(unusedReconcile.promise)
      .mockReturnValueOnce(nextDayRequest.promise);
    let done!: Promise<unknown>;
    act(() => { done = mutation.result.current.mutateAsync({ id: 2, dto: { name: editedName } }); });
    await waitFor(() => expect(dashboard.result.current.data?.rows[1]?.name).toBe(editedName));
    let fetched!: Promise<unknown>;
    act(() => { fetched = client.invalidateQueries({ queryKey: dueKey }); });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await act(async () => {
      beforeCommit.resolve(asPage({ ...serverDue, rows: [row1, clientWithType, renamingOtherClient] }));
      await fetched;
      expect(client.getQueryState(dueKey)?.dataUpdateCount).toBe(2);
      expect(dashboard.result.current.data?.rows[2]?.name).toBe(row3.name);
      request.resolve({ data: { id: 2 } });
      await done;
      koreaToday.mockReturnValue(new Date(nextDay + "T03:00:00Z"));
      dashboard.rerender();
    });
    await waitFor(() => expect(mutation.result.current.isSuccess).toBe(true));
    expect(client.getQueryData(nextDueKey)).toBeUndefined();
    expect(dashboard.result.current.data?.rows[2]?.name).toBe(renamingOtherClient.name);
    expect(dashboard.result.current.data?.rows[1]?.name).toBe(editedName);
  });

  it("lets reconciliation win on an equal timestamp when a mounted dashboard never rendered the pending edit", async () => {
    const wallClock = jest.spyOn(Date, "now").mockReturnValue(Date.now());
    const client = createDashboardQueryClient();
    client.setQueryData(dueKey, serverDue);
    const wrapper = dashboardWrapper(client);
    const observedStates: Array<string | undefined> = [];
    const dashboard = renderHook(() => {
      const due = useDashboardDue();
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
        expect(dashboard.result.current.data?.rows[1]?.type).toBe(reconciledRow.type);
        expect(dashboard.result.current.isFetching).toBe(false);
        expect(edit.result.current.isSuccess).toBe(true);
      });
      expect(observedStates).not.toContain("pending");
      const [mutation] = client.getMutationCache().getAll();
      expect(client.getQueryState(dueKey)).toMatchObject({
        dataUpdateCount: 2, dataUpdatedAt: mutation.state.submittedAt,
      });
      expect(dashboard.result.current.data?.rows[1]?.name).toBe(reconciledRow.name);
    } finally {
      stop();
      wallClock.mockRestore();
    }
  });

  it("keeps an edit observed as pending across unmount and acknowledgement until the remount refetch lands", async () => {
    const queryClient = createDashboardQueryClient();
    queryClient.setQueryData(dueKey, serverDue);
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
    expect(placeholder).toBe(serverDue);

    act(() => { dashboard.queryClient.setQueryData(dueKey, newerDue); });
    dashboard.rerender();
    expect(dashboard.queryClient.getQueryData(dueKey)).toEqual(newerDue);
    expect(dashboard.result.current.data).toBe(placeholder);

    const fetched = { ...newerDue, asOf: nextDay };
    act(() => newDayRequest.resolve(asPage(fetched)));
    await waitFor(() => expect(dashboard.result.current.data).toEqual(fetched));
  });

  it("keeps separate placeholder counts for two dashboards displaying the same snapshot object", async () => {
    const DayContext = createContext(summary.asOf);
    koreaToday.mockImplementation(() => new Date(useContext(DayContext) + "T03:00:00Z"));
    const queryClient = createDashboardQueryClient();
    queryClient.setQueryData(dueKey, serverDue);

    function mountWithDay() {
      let day = summary.asOf;
      const dashboard = renderHook(useDashboardDue, {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            <DayContext.Provider value={day}>{children}</DayContext.Provider>
          </QueryClientProvider>
        ),
      });
      return {
        ...dashboard,
        goToNextDay() {
          day = nextDay;
          dashboard.rerender();
        },
      };
    }

    const first = mountWithDay();
    const second = mountWithDay();
    expect(first.result.current.data).toBe(serverDue);
    expect(second.result.current.data).toBe(serverDue);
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
    expect(queryClient.getQueryData(dueKey)).toBe(serverDue);
    expect(second.result.current.data).toBe(serverDue);

    second.goToNextDay();
    expect(second.result.current.data).toBe(serverDue);
    first.rerender();
    expectProjection(first.result.current.data, editedDue);

    const fetched = { ...reconciledDue, asOf: nextDay };
    act(() => nextDayRequest.resolve(asPage(fetched)));
    await waitFor(() => {
      expect(first.result.current.data).toEqual(fetched);
      expect(second.result.current.data).toEqual(fetched);
    });
  });
});
