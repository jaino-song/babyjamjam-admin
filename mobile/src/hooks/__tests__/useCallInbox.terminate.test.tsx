import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";

import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { api } from "@/lib/api/client";
import { clientQueryKeys } from "../useClients";
import { dashboardQueryKeys } from "../useDashboardDue";
import { employeeQueryKeys } from "../useEmployees";
import { serviceRecordQueryKeys } from "../useServiceRecords";
import { callInboxKeys, useCallInboxTerminationRefresh, useConfirmDraft } from "../useCallInbox";

jest.mock("@/lib/api/client", () => ({ api: { post: jest.fn() } }));

const post = jest.mocked(api.post);

function setup() {
  const queryClient = new QueryClient();
  const invalidate = jest.spyOn(queryClient, "invalidateQueries");
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  return { wrapper, invalidate };
}

beforeEach(() => { post.mockReset(); });

it("refreshes termination-dependent queries for the client returned by confirm", async () => {
  const { wrapper, invalidate } = setup();
  const clientId = 71;
  post.mockResolvedValueOnce({ data: { clientId } });
  const { result } = renderHook(() => useConfirmDraft("draft-1"), { wrapper });
  const body = { changes: { serviceStatus: "terminated" }, confirmTermination: true } as const;

  await act(async () => { await result.current.mutateAsync(body); });

  expect(post).toHaveBeenCalledWith("/client-drafts/draft-1/confirm", body);
  expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(expect.arrayContaining([
    callInboxKeys.all,
    clientQueryKeys.all,
    dashboardQueryKeys.dueAll(),
    clientQueryKeys.detail(clientId),
    employeeQueryKeys.all,
    serviceRecordQueryKeys.clientOverview(clientId),
    messageTriggerKeys.all,
    ["messages", "logs"],
  ]));
});

it("only refreshes ordinary queries when confirming without the termination flag", async () => {
  const { wrapper, invalidate } = setup();
  post.mockResolvedValueOnce({ data: { clientId: 71 } });
  const { result } = renderHook(() => useConfirmDraft("draft-1"), { wrapper });

  await act(async () => { await result.current.mutateAsync({ changes: { serviceStatus: "terminated" } }); });

  expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
    callInboxKeys.all,
    clientQueryKeys.all,
    dashboardQueryKeys.dueAll(),
  ]);
});

it("refreshes call inbox, clients, and the specific client on a stale preview", () => {
  const { wrapper, invalidate } = setup();
  const { result } = renderHook(() => useCallInboxTerminationRefresh(), { wrapper });

  act(() => { result.current(71); });

  expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
    callInboxKeys.all,
    clientQueryKeys.all,
    clientQueryKeys.detail(71),
  ]);
  expect(post).not.toHaveBeenCalled();
});
