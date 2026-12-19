import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import type { ReactNode } from "react";

import { useUpdateClient as useFeatureUpdate } from "@/features/clients/hooks/use-clients";
import { api } from "@/lib/api/client";

import { useUpdateClient } from "../useClients";
import { dashboardQueryKeys, useDashboardDue } from "../useDashboardStats";

const clientHookFamilies = [
  { family: "legacy", useEdit: useUpdateClient },
  { family: "feature", useEdit: useFeatureUpdate },
];
const day = "2026-06-10";
const nextDay = "2026-06-11";
const clientId = 77;
const dueKey = dashboardQueryKeys.due(50, day);
const originalApiAdapter = api.defaults.adapter;
const originalAxiosAdapter = axios.defaults.adapter;

afterEach(() => {
  api.defaults.adapter = originalApiAdapter;
  axios.defaults.adapter = originalAxiosAdapter;
});

function reply(config: InternalAxiosRequestConfig, data: unknown, status = 200): AxiosResponse {
  return { config, data, status, statusText: String(status), headers: {} };
}

function duePage(name: string, asOf = day) {
  return {
    asOf,
    windowBusinessDays: 3,
    stats: {
      activeClients: 1,
      contractsNotSent: 0,
      contractsPendingSignature: 0,
      upcomingThisMonth: 0,
      upcomingNextMonth: 0,
    },
    counts: { starting: 1, ending: 0, total: 1 },
    page: 1,
    limit: 50,
    total: 1,
    totalPages: 1,
    data: [{ id: clientId, name, due: { group: "starting", date: asOf, businessDaysLeft: 0 } }],
  };
}

function setUp(useEdit: typeof useUpdateClient) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const calls: InternalAxiosRequestConfig[] = [];
  const pending: { resolve: (response: AxiosResponse) => void; reject: (error: AxiosError) => void }[] = [];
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

  const mutation = renderHook(useEdit, { wrapper });
  const save = () => act(async () => {
    await mutation.result.current.mutateAsync({ id: clientId, dto: { name: "my save" } });
  });
  const mountDashboard = () => {
    const displayed: { asOf: string | undefined; name: string | undefined }[] = [];
    const view = renderHook(({ asOf }) => {
      const due = useDashboardDue(asOf);
      const page = due.data?.pages[0];
      displayed.push({ asOf: page?.asOf, name: page?.data[0]?.name });
      return due;
    }, { wrapper, initialProps: { asOf: day } });
    const names = () => displayed.flatMap(({ name }) => name === undefined ? [] : [name]);
    return { ...view, displayed, names };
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

describe.each(clientHookFamilies)("$family client edits with desktop API replays", ({ useEdit }) => {
  it("displays a post-save transport replay on first load even if the follow-up fails", async () => {
    const { calls, save, mountDashboard, answer, failNetwork, failHttp } = setUp(useEdit);
    const { result, names } = mountDashboard();
    await waitFor(() => expect(calls).toHaveLength(1));
    await save();
    expect(calls).toHaveLength(1);

    await failNetwork(0);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ _retry: true, params: { page: 1 } });
    await answer(1, duePage("newer server name"));
    await waitFor(() => expect(calls).toHaveLength(3));
    await failHttp(2, 503);

    await waitFor(() => expect(result.current).toMatchObject({ fetchStatus: "idle", isRefetchError: true }));
    expect(calls).toHaveLength(3);
    expect(names()[0]).toBe("newer server name");
    expect(names().at(-1)).toBe("newer server name");
    expect(names()).not.toContain("my save");
  });

  it("keeps the saved name over a transport replay sent before acknowledgement", async () => {
    const { calls, save, mountDashboard, answer, failNetwork } = setUp(useEdit);
    const { result, names } = mountDashboard();
    await waitFor(() => expect(calls).toHaveLength(1));
    await failNetwork(0);
    await waitFor(() => expect(calls).toHaveLength(2));
    await save();

    await answer(1, duePage("old name"));
    await waitFor(() => {
      expect(calls).toHaveLength(3);
      expect(names()[0]).toBeDefined();
    });
    await answer(2, duePage("my save"));

    await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
    expect(names()[0]).toBe("my save");
    expect(names()).not.toContain("old name");
    expect(calls).toHaveLength(3);
  });

  it("displays a post-save transport replay on the first new-day render", async () => {
    const { queryClient, calls, save, mountDashboard, answer, failNetwork } = setUp(useEdit);
    queryClient.setQueryData(dueKey, { pages: [duePage("old name")], pageParams: [1] });
    const { result, rerender, displayed } = mountDashboard();
    expect(calls).toHaveLength(0);
    expect(result.current.data?.pages[0].data[0]?.name).toBe("old name");

    rerender({ asOf: nextDay });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(result.current.isPlaceholderData).toBe(true);
    expect(result.current.data?.pages[0].asOf).toBe(day);
    expect(result.current.data?.pages[0].data[0]?.name).toBe("old name");
    await save();
    await waitFor(() => expect(result.current.data?.pages[0].data[0]?.name).toBe("my save"));
    expect(result.current.isPlaceholderData).toBe(true);

    await failNetwork(0);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ _retry: true, params: { page: 1 } });
    await answer(1, duePage("newer server name", nextDay));
    await waitFor(() => {
      expect(calls).toHaveLength(3);
      expect(result.current.data?.pages[0].asOf).toBe(nextDay);
    });
    await answer(2, duePage("newer server name", nextDay));

    await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
    expect(displayed.find(({ asOf }) => asOf === nextDay)?.name).toBe("newer server name");
    expect(calls).toHaveLength(3);
  });

  it("displays the first response from a session-refresh replay sent after acknowledgement", async () => {
    const refreshAdapter = jest.fn(async (config: InternalAxiosRequestConfig) => {
      if (config.method !== "post" || config.url !== "/api/auth/refresh") {
        throw new Error(`Unexpected refresh request: ${config.method} ${config.url}`);
      }
      return reply(config, null);
    });
    axios.defaults.adapter = refreshAdapter;
    const { calls, save, mountDashboard, answer, failHttp } = setUp(useEdit);
    const { result, names } = mountDashboard();
    await waitFor(() => expect(calls).toHaveLength(1));
    await save();

    await failHttp(0, 401);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ _appAuthRetry: true });
    expect(calls[1]).not.toHaveProperty("_retry");
    expect(refreshAdapter).toHaveBeenCalledTimes(1);
    await answer(1, duePage("newer server name"));
    await waitFor(() => {
      expect(calls).toHaveLength(3);
      expect(names()[0]).toBeDefined();
    });
    await answer(2, duePage("newer server name"));

    await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
    expect(names()[0]).toBe("newer server name");
    expect(names()).not.toContain("my save");
    expect(calls).toHaveLength(3);
  });
});
