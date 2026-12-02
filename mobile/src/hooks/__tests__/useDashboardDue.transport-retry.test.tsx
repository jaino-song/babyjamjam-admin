import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { refreshApplicationSession } from "@/lib/auth/session-refresh";

import { useUpdateClient } from "../useClients";
import { dashboardQueryKeys, fetchDashboardDue, useDashboardDue } from "../useDashboardDue";

jest.mock("../useKoreaToday", () => ({ useKoreaToday: () => new Date("2026-06-09T15:00:00Z") }));
jest.mock("@/lib/observability/capture-service-record-error", () => ({
  captureApiError: jest.fn(),
  captureSessionRefreshNetworkError: jest.fn(),
}));
jest.mock("@/lib/auth/session-refresh", () => ({
  refreshApplicationSession: jest.fn(() => Promise.resolve()),
  getApplicationSessionRefreshGeneration: jest.fn(() => 0),
}));

const dueKey = dashboardQueryKeys.due("2026-06-10");
const clientId = 77;
const originalAdapter = api.defaults.adapter;

afterEach(() => {
  api.defaults.adapter = originalAdapter;
  jest.clearAllMocks();
});

function reply(config: InternalAxiosRequestConfig, data: unknown, status = 200): AxiosResponse {
  return { config, data, status, statusText: String(status), headers: {} };
}

function duePage(name: string | null, page = 1, totalPages = 1) {
  return {
    asOf: "2026-06-10",
    stats: {
      activeClients: 1,
      contractsNotSent: 0,
      contractsPendingSignature: 0,
      upcomingThisMonth: 0,
      upcomingNextMonth: 0,
    },
    counts: { starting: 1, ending: 0, total: 1 },
    page,
    limit: 100,
    total: 1,
    totalPages,
    data: name === null ? [] : [{ id: clientId, name, due: { group: "starting" } }],
  };
}

function setUp() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const calls: InternalAxiosRequestConfig[] = [];
  const pending: Array<{ resolve: (response: AxiosResponse) => void; reject: (error: AxiosError) => void }> = [];
  api.defaults.adapter = async (config) => {
    if (config.method === "patch" && config.url === `/clients/${clientId}`) {
      return reply(config, { id: clientId, name: "my save" });
    }
    if (config.method !== "get" || config.url !== "/dashboard/due") {
      throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    }
    calls.push(config);
    return new Promise<AxiosResponse>((resolve, reject) => { pending.push({ resolve, reject }); });
  };

  const mutation = renderHook(useUpdateClient, { wrapper });
  const save = () => act(async () => {
    await mutation.result.current.mutateAsync({ id: clientId, dto: { name: "my save" } });
  });
  const mountDashboard = () => {
    const displayed: string[] = [];
    const view = renderHook(() => {
      const due = useDashboardDue();
      const row = due.data?.rows[0];
      if (row) displayed.push(row.name);
      return due;
    }, { wrapper });
    return { displayed, result: view.result };
  };
  const answer = (index: number, data: ReturnType<typeof duePage>) => act(async () => {
    pending[index].resolve(reply(calls[index], data));
  });
  const failNetwork = (index: number) => act(async () => {
    pending[index].reject(new AxiosError("Network Error", "ERR_NETWORK", calls[index]));
  });
  const failHttp = (index: number, status: 401 | 503) => act(async () => {
    const config = calls[index];
    const code = status === 401 ? "ERR_BAD_REQUEST" : "ERR_BAD_RESPONSE";
    pending[index].reject(new AxiosError(`HTTP ${status}`, code, config, undefined, reply(config, null, status)));
  });

  return { queryClient, calls, save, mountDashboard, answer, failNetwork, failHttp };
}

it("displays the post-save network replay even if the follow-up fails", async () => {
  const { queryClient, calls, save, mountDashboard, answer, failNetwork, failHttp } = setUp();
  const { displayed, result } = mountDashboard();
  await waitFor(() => expect(calls).toHaveLength(1));
  await save();
  expect(calls).toHaveLength(1);

  await failNetwork(0);
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]).toMatchObject({ _networkRetry: true, params: { page: 1 } });
  await answer(1, duePage("newer server name"));
  await waitFor(() => expect(calls).toHaveLength(3));
  await failHttp(2, 503);

  await waitFor(() => {
    expect(queryClient.getQueryState(dueKey)).toMatchObject({ status: "error", fetchStatus: "idle" });
    expect(result.current.isFetching).toBe(false);
  });
  expect(calls).toHaveLength(3);
  expect(queryClient.getQueryData(dueKey)).toMatchObject({ rows: [{ name: "newer server name" }] });
  expect(displayed[0]).toBe("newer server name");
  expect(displayed.at(-1)).toBe("newer server name");
  expect(displayed).not.toContain("my save");
});

it("keeps the saved name over a network replay sent before the save", async () => {
  const { calls, save, mountDashboard, answer, failNetwork } = setUp();
  const { displayed, result } = mountDashboard();
  await waitFor(() => expect(calls).toHaveLength(1));
  await failNetwork(0);
  await waitFor(() => expect(calls).toHaveLength(2));
  await save();

  await answer(1, duePage("old name"));
  await waitFor(() => {
    expect(calls).toHaveLength(3);
    expect(displayed[0]).toBeDefined();
  });
  await answer(2, duePage("my save"));

  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(displayed[0]).toBe("my save");
  expect(displayed).not.toContain("old name");
  expect(result.current.data?.rows[0]?.name).toBe("my save");
  expect(calls).toHaveLength(3);
});

it("displays the post-save network replay of an unobserved shell prefetch", async () => {
  const { queryClient, calls, save, mountDashboard, answer, failNetwork } = setUp();
  const prefetch = queryClient.prefetchQuery({ queryKey: dueKey, queryFn: fetchDashboardDue, staleTime: 60_000 });
  await waitFor(() => expect(calls).toHaveLength(1));
  await save();
  await failNetwork(0);
  await waitFor(() => expect(calls).toHaveLength(2));
  await answer(1, duePage("newer server name"));
  await act(async () => { await prefetch; });
  expect(calls).toHaveLength(2);

  const { displayed, result } = mountDashboard();
  await waitFor(() => expect(calls).toHaveLength(3));
  await answer(2, duePage("newer server name"));

  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(displayed[0]).toBe("newer server name");
  expect(displayed).not.toContain("my save");
  expect(calls).toHaveLength(3);
});

it("displays the post-save replay sent after a session refresh", async () => {
  const { calls, save, mountDashboard, answer, failHttp } = setUp();
  const { displayed, result } = mountDashboard();
  await waitFor(() => expect(calls).toHaveLength(1));
  await save();
  await failHttp(0, 401);
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]).toMatchObject({ _appAuthRetry: true, params: { page: 1 } });

  await answer(1, duePage("newer server name"));
  await waitFor(() => {
    expect(calls).toHaveLength(3);
    expect(displayed[0]).toBeDefined();
  });
  await answer(2, duePage("newer server name"));

  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(displayed[0]).toBe("newer server name");
  expect(displayed).not.toContain("my save");
  expect(calls).toHaveLength(3);
  expect(refreshApplicationSession).toHaveBeenCalledTimes(1);
});

it("keeps the saved name when only page two is replayed after the save", async () => {
  const { calls, save, mountDashboard, answer, failNetwork } = setUp();
  const { displayed, result } = mountDashboard();
  await waitFor(() => expect(calls).toHaveLength(1));
  await save();
  await answer(0, duePage("old name", 1, 2));

  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1].params.page).toBe(2);
  await failNetwork(1);
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2]).toMatchObject({ _networkRetry: true, params: { page: 2 } });
  await answer(2, duePage(null, 2, 2));
  await waitFor(() => {
    expect(calls).toHaveLength(4);
    expect(displayed[0]).toBeDefined();
  });
  await answer(3, duePage("my save", 1, 2));
  await waitFor(() => expect(calls).toHaveLength(5));
  await answer(4, duePage(null, 2, 2));

  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(displayed[0]).toBe("my save");
  expect(displayed).not.toContain("old name");
  expect(result.current.data?.rows[0]?.name).toBe("my save");
  expect(calls.map((config) => config.params.page)).toEqual([1, 2, 2, 1, 2]);
});
