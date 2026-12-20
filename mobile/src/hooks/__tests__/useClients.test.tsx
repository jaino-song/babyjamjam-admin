import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { clientQueryKeys, useAllClients, useClient, useCreateClient, useUpdateClient } from "../useClients";

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
  },
}));

const mockedApiGet = api.get as jest.MockedFunction<typeof api.get>;

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return function HookWrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("useClient", () => {
  beforeEach(() => {
    mockedApiGet.mockReset();
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "does not fetch client details for invalid id %s",
    async (id) => {
      renderHook(() => useClient(id), {
        wrapper: createWrapper(),
      });

      await Promise.resolve();

      expect(mockedApiGet).not.toHaveBeenCalled();
    }
  );

  it("fetches client details for positive finite ids", async () => {
    mockedApiGet.mockResolvedValue({ data: { id: 7, name: "Client 7" } });

    const { result } = renderHook(() => useClient(7), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.data?.id).toBe(7));

    expect(mockedApiGet).toHaveBeenCalledWith("/clients/7");
  });
  it("leaves the standard detail query cached while the wizard waits for a successful fetch", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30 * 60 * 1000, retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const cached = { id: 7, name: "Cached Client", allocationVersion: "old" };
    queryClient.setQueryData(clientQueryKeys.detail(7), cached);

    const normal = renderHook(() => useClient(7), { wrapper });
    expect(normal.result.current.data).toEqual(cached);
    expect(mockedApiGet).not.toHaveBeenCalled();

    mockedApiGet.mockRejectedValueOnce(new Error("fetch failed"));
    const wizard = renderHook(() => useClient(7, { freshOnMount: true }), { wrapper });
    expect(wizard.result.current.data).toBeUndefined();
    await waitFor(() => expect(wizard.result.current.isError).toBe(true));
    expect(wizard.result.current.data).toBeUndefined();
    expect(normal.result.current.data).toEqual(cached);
  });
});

describe("useAllClients", () => {
  beforeEach(() => {
    mockedApiGet.mockReset();
  });

  it.each([
    [{ id: 1, name: "Array client" }],
    { data: [{ id: 2, name: "Data client" }] },
    { items: [{ id: 3, name: "Items client" }] },
  ])("accepts the supported client list response shape", async (payload) => {
    mockedApiGet.mockResolvedValue({ data: payload });

    const { result } = renderHook(() => useAllClients(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toHaveLength(1);
  });

  it("keeps a valid empty client list as a successful read", async () => {
    mockedApiGet.mockResolvedValue({ data: [] });

    const { result } = renderHook(() => useAllClients(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toEqual([]);
  });

  it("surfaces malformed client list responses as query errors", async () => {
    mockedApiGet.mockResolvedValue({ data: { clients: [] } });

    const { result } = renderHook(() => useAllClients(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(result.current.data).toBeUndefined();
  });

  it("surfaces failed client list requests as query errors", async () => {
    mockedApiGet.mockRejectedValue(new Error("network failure"));

    const { result } = renderHook(() => useAllClients(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(result.current.data).toBeUndefined();
  });
});

describe("client mutations", () => {
  it("invalidates the dashboard due list after creating a client", async () => {
    jest.mocked(api.post).mockResolvedValueOnce({ data: { id: 7 } });
    const { result } = renderHook(() => ({
      mutation: useCreateClient(),
      queryClient: useQueryClient(),
    }), { wrapper: createWrapper() });
    const invalidate = jest.spyOn(result.current.queryClient, "invalidateQueries");

    await act(async () => {
      await result.current.mutation.mutateAsync({
        name: "New client", primaryEmployeeId: null, careCenter: false, voucherClient: false, breastPump: false,
      });
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
  });

  it("invalidates the dashboard due list after updating a client", async () => {
    jest.mocked(api.patch).mockResolvedValueOnce({ data: { id: 7 } });
    const { result } = renderHook(() => ({
      mutation: useUpdateClient(),
      queryClient: useQueryClient(),
    }), { wrapper: createWrapper() });
    const invalidate = jest.spyOn(result.current.queryClient, "invalidateQueries");

    await act(async () => {
      await result.current.mutation.mutateAsync({ id: 7, dto: { startDate: "2026-06-12" } });
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
  });
});

it("leaves an unobserved dashboard entry untouched and invalidated after a name edit", async () => {
  const key = ["dashboard", "due", { day: "2026-12-02" }] as const;
  const before = {
    counts: { starting: 1, ending: 0, total: 1 },
    rows: [{ id: 7, name: "Old name", type: "standard" }],
  };
  jest.mocked(api.patch).mockResolvedValueOnce({ data: { id: 7 } });
  const { result } = renderHook(() => ({
    mutation: useUpdateClient(),
    queryClient: useQueryClient(),
  }), { wrapper: createWrapper() });
  const { queryClient } = result.current;
  queryClient.setQueryData(key, before);

  await act(async () => {
    await result.current.mutation.mutateAsync({ id: 7, dto: { name: "New name" } });
  });

  expect(queryClient.getQueryData(key)).toBe(before);
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
});
