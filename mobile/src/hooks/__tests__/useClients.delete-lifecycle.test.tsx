import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { clientQueryKeys, useDeleteClient } from "../useClients";

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
    delete: jest.fn(),
  },
}));

const mockedApiDelete = api.delete as jest.MockedFunction<typeof api.delete>;

type CachedClient = { id: number; name: string };

const dashboardEntries = [
  { day: "2026-12-02", group: "starting" },
  { day: "2026-12-03", group: "ending" },
].map(({ day, group }) => ({
  key: ["dashboard", "due", { day }] as const,
  data: {
    asOf: day,
    stats: { activeClients: 1 },
    counts: { starting: Number(group === "starting"), ending: Number(group === "ending"), total: 1 },
    rows: [{ id: 1, name: "target", due: { group, date: day, businessDaysLeft: 0 } }],
  },
}));

function expectDashboardRowsRemoved(queryClient: QueryClient) {
  for (const { key, data } of dashboardEntries) {
    expect(queryClient.getQueryData(key)).toEqual({
      ...data,
      counts: { starting: 0, ending: 0, total: 0 },
      rows: [],
    });
  }
}

function seedCache(queryClient: QueryClient) {
  for (const { key, data } of dashboardEntries) queryClient.setQueryData(key, data);
  queryClient.setQueryData(clientQueryKeys.all, [
    { id: 1, name: "target" },
    { id: 2, name: "keep" },
  ]);
  queryClient.setQueryData(clientQueryKeys.list(1, 10), {
    data: [
      { id: 1, name: "target" },
      { id: 2, name: "keep" },
    ],
    total: 2,
    page: 1,
    limit: 10,
    totalPages: 1,
  });
}

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  seedCache(queryClient);

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  const { result } = renderHook(() => useDeleteClient(), { wrapper });
  return { queryClient, result };
}

function cachedIds(queryClient: QueryClient): number[] {
  return (queryClient.getQueryData<CachedClient[]>(clientQueryKeys.all) ?? []).map((c) => c.id);
}

describe("useDeleteClient lifecycle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("removes the client before the request resolves and keeps it absent on success", async () => {
    let resolveDelete: (() => void) | undefined;
    mockedApiDelete.mockImplementation(
      () => new Promise((resolve) => {
        resolveDelete = () => resolve({ data: undefined } as never);
      }),
    );

    const { queryClient, result } = setup();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    result.current.mutate(1);

    // Optimistic removal happens while the DELETE is still in flight.
    await waitFor(() => expect(cachedIds(queryClient)).toEqual([2]));
    expect(result.current.isPending).toBe(true);
    await waitFor(() => expect(mockedApiDelete).toHaveBeenCalledWith("/clients/1"));
    expectDashboardRowsRemoved(queryClient);

    resolveDelete?.();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(cachedIds(queryClient)).toEqual([2]);
    expectDashboardRowsRemoved(queryClient);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
  });

  it("restores the exact previous cache when the request fails", async () => {
    let rejectDelete: (() => void) | undefined;
    mockedApiDelete.mockImplementation(
      () => new Promise((_resolve, reject) => {
        rejectDelete = () => reject(new Error("boom"));
      }),
    );

    const { queryClient, result } = setup();
    result.current.mutate(1);

    await waitFor(() => expect(cachedIds(queryClient)).toEqual([2]));
    await waitFor(() => expect(mockedApiDelete).toHaveBeenCalledWith("/clients/1"));
    expectDashboardRowsRemoved(queryClient);

    rejectDelete?.();

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cachedIds(queryClient)).toEqual([1, 2]);
    expect(queryClient.getQueryData(clientQueryKeys.list(1, 10))).toMatchObject({
      data: [{ id: 1, name: "target" }, { id: 2, name: "keep" }],
      total: 2,
    });
    for (const { key, data } of dashboardEntries) {
      expect(queryClient.getQueryData(key)).toEqual(data);
    }
  });

  it("does not let a dashboard load already in flight bring back the deleting client", async () => {
    const { queryClient, result } = setup();
    const { key, data } = dashboardEntries[0];
    let resolveLoad: (() => void) | undefined;
    const queryFn = jest.fn(() => new Promise<typeof data>((resolve) => {
      resolveLoad = () => resolve(data);
    }));
    const fetch = queryClient.fetchQuery({ queryKey: key, queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe("fetching");

    let resolveDelete: (() => void) | undefined;
    mockedApiDelete.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDelete = () => resolve({ data: undefined } as never);
    }));
    result.current.mutate(1);
    await waitFor(() => expect(mockedApiDelete).toHaveBeenCalledWith("/clients/1"));

    resolveLoad?.();
    await fetch;
    expectDashboardRowsRemoved(queryClient);
    expect(result.current.isPending).toBe(true);

    resolveDelete?.();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });
});
