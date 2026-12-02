import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { useAllClients, useClient, useCreateClient, useUpdateClient } from "../useClients";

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

describe("useUpdateClient dashboard due cache", () => {
  const dueKey = ["dashboard", "due", { day: "2026-12-02" }] as const;
  const previousDue = {
    asOf: "2026-12-02",
    stats: { activeClients: 1 },
    counts: { starting: 1, ending: 0, total: 1 },
    rows: [{
      id: 7,
      name: "Old name",
      type: "standard",
      due: { group: "starting", date: "2026-12-03", businessDaysLeft: 1 },
    }],
  };

  function setup() {
    const { result } = renderHook(() => ({
      mutation: useUpdateClient(),
      queryClient: useQueryClient(),
    }), { wrapper: createWrapper() });
    const { queryClient } = result.current;
    queryClient.setQueryData(dueKey, previousDue);
    return { result, queryClient };
  }

  function deferPatch() {
    let resolvePatch: (() => void) | undefined;
    let rejectPatch: ((error: Error) => void) | undefined;
    const patch = jest.mocked(api.patch);
    patch.mockClear();
    patch.mockImplementationOnce(() => new Promise((resolve, reject) => {
      resolvePatch = () => resolve({ data: { id: 7 } });
      rejectPatch = reject;
    }));
    return {
      patch,
      resolve: () => resolvePatch?.(),
      reject: (error: Error) => rejectPatch?.(error),
    };
  }

  it("shows the new name while PATCH is in flight without changing due data", async () => {
    const { patch, resolve } = deferPatch();
    const { queryClient, result } = setup();
    const variables = { id: 7, dto: { name: "New name" } };

    act(() => result.current.mutation.mutate(variables));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/clients/7", variables.dto));

    const current = queryClient.getQueryData<typeof previousDue>(dueKey);
    expect(current?.rows[0]?.name).toBe("New name");
    expect(current?.rows[0]?.due).toBe(previousDue.rows[0]?.due);
    expect(current?.counts).toBe(previousDue.counts);

    act(resolve);
    await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true));
  });

  it.each([{ type: null }, { type: "premium" }])(
    "shows dashboard client type $type while PATCH is in flight",
    async (dto) => {
      const { patch, resolve } = deferPatch();
      const { queryClient, result } = setup();

      act(() => result.current.mutation.mutate({ id: 7, dto }));
      await waitFor(() => expect(patch).toHaveBeenCalledWith("/clients/7", dto));

      const current = queryClient.getQueryData<typeof previousDue>(dueKey);
      const row = current?.rows[0];
      if (dto.type === null) {
        expect(row?.type).toBeNull();
      } else {
        expect(row?.type).toBe(dto.type);
      }
      expect(row?.name).toBe(previousDue.rows[0]?.name);
      expect(row?.due).toBe(previousDue.rows[0]?.due);
      expect(current?.counts).toBe(previousDue.counts);

      act(resolve);
      await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true));
    },
  );

  it("does not let a dashboard load already in flight overwrite the optimistic name", async () => {
    const { queryClient, result } = setup();
    let resolveLoad: (() => void) | undefined;
    const queryFn = jest.fn(() => new Promise<typeof previousDue>((resolve) => {
      resolveLoad = () => resolve(previousDue);
    }));
    const fetch = queryClient.fetchQuery({ queryKey: dueKey, queryFn });
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(dueKey)?.fetchStatus).toBe("fetching");

    const { patch, resolve } = deferPatch();
    const variables = { id: 7, dto: { name: "New name" } };
    act(() => result.current.mutation.mutate(variables));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/clients/7", variables.dto));
    expect(queryClient.getQueryData<typeof previousDue>(dueKey)?.rows[0]?.name).toBe(variables.dto.name);

    await act(async () => {
      resolveLoad?.();
      await fetch;
    });
    expect(queryClient.getQueryData<typeof previousDue>(dueKey)?.rows[0]?.name).toBe(variables.dto.name);
    expect(result.current.mutation.isPending).toBe(true);

    act(resolve);
    await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true));
  });

  it("restores the previous name and leaves the unobserved dashboard entry invalidated on failure", async () => {
    const { patch, reject } = deferPatch();
    const { queryClient, result } = setup();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const variables = { id: 7, dto: { name: "New name" } };

    act(() => result.current.mutation.mutate(variables));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/clients/7", variables.dto));
    expect(queryClient.getQueryData<typeof previousDue>(dueKey)?.rows[0]?.name).toBe("New name");

    act(() => reject(new Error("PATCH failed")));
    await waitFor(() => expect(result.current.mutation.isError).toBe(true));

    expect(queryClient.getQueryData(dueKey)).toEqual(previousDue);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
    expect(queryClient.getQueryState(dueKey)?.isInvalidated).toBe(true);
  });

  it("does not cancel or change the dashboard cache for a date-only update", async () => {
    const { patch, resolve } = deferPatch();
    const { queryClient, result } = setup();
    const cancel = jest.spyOn(queryClient, "cancelQueries");
    const variables = { id: 7, dto: { startDate: "2026-12-15" } };

    act(() => result.current.mutation.mutate(variables));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/clients/7", variables.dto));

    expect(queryClient.getQueryData(dueKey)).toBe(previousDue);
    expect(cancel).not.toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });

    act(resolve);
    await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true));
  });
});
