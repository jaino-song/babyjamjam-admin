import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";

import { api } from "@/lib/api/client";
import { useUpdateClient } from "../useClients";
import { dashboardQueryKeys, useDashboardDue, type DashboardDueData } from "../useDashboardDue";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), patch: jest.fn() } }));
jest.mock("../useKoreaToday", () => ({
  useKoreaToday: () => new Date("2026-12-03T00:00:00+09:00"),
}));

it("keeps the server mismatch flag while projecting a pending name edit", async () => {
  const serverRow = {
    id: 12,
    name: "QA 고객",
    servicePeriodMismatch: true,
    due: { group: "ending", date: "2026-12-04", businessDaysLeft: 1 },
  };
  jest.mocked(api.get).mockResolvedValueOnce({
    data: {
      asOf: "2026-12-03",
      stats: {
        activeClients: 1, contractsNotSent: 0, contractsPendingSignature: 0,
        upcomingThisMonth: 0, upcomingNextMonth: 0,
      },
      counts: { starting: 0, ending: 1, total: 1 },
      data: [serverRow],
      page: 1,
      limit: 100,
      total: 1,
      totalPages: 1,
    },
  });
  const editError = new Error("edit ended");
  let endEdit!: (error: Error) => void;
  const pendingRequest = new Promise<never>((_, reject) => { endEdit = reject; });
  jest.mocked(api.patch).mockReturnValueOnce(pendingRequest);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result, unmount } = renderHook(() => ({ due: useDashboardDue(), edit: useUpdateClient() }), { wrapper });
  let editDone: Promise<unknown> | undefined;

  try {
    await waitFor(() => expect(result.current.due.data?.rows).toEqual([serverRow]));
    act(() => {
      editDone = result.current.edit.mutateAsync({ id: 12, dto: { name: "QA 수정 고객" } }).catch((error: unknown) => error);
    });
    await waitFor(() => {
      expect(result.current.edit.isPending).toBe(true);
      expect(result.current.due.data?.rows[0]).toMatchObject({ name: "QA 수정 고객", servicePeriodMismatch: true });
    });
    const key = dashboardQueryKeys.due("2026-12-03");
    expect(queryClient.getQueryData<DashboardDueData>(key)?.rows).toEqual([serverRow]);
  } finally {
    if (editDone) {
      await act(async () => {
        endEdit(editError);
        await editDone;
      });
    }
    unmount();
    queryClient.clear();
  }
});
