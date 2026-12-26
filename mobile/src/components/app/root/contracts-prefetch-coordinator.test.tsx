import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import { dashboardQueryKeys } from "@/hooks/useDashboardDue";
import { infiniteContractsQueryKeys } from "@/hooks/useInfiniteContracts";
import { useInfiniteClients } from "@/hooks/useInfiniteClients";
import { api } from "@/lib/api/client";
import { eformsignApi } from "@/services/api";

import { ContractsPrefetchCoordinator } from "./contracts-prefetch-coordinator";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/services/api", () => ({
  eformsignApi: { getAuthStatus: jest.fn(), getAllDocuments: jest.fn() },
}));
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({ data: mockBranchId ? { branchId: mockBranchId } : undefined }),
}));

const mockGet = jest.mocked(api.get);
const mockGetAuthStatus = jest.mocked(eformsignApi.getAuthStatus);
const mockGetAllDocuments = jest.mocked(eformsignApi.getAllDocuments);
const readyAuth = { hasAppAuthToken: true, providerSession: "server-only" } as const;
const firstBranch = "synthetic-branch-a";
const secondBranch = "synthetic-branch-b";
let mockBranchId: string | undefined;
let queryClient: QueryClient;

function getPath(url: string) {
  // The shell used an Axios params object, while the list puts params in the URL.
  return url.split("?", 1)[0];
}

function getCount(path: string) {
  return mockGet.mock.calls.filter(([url]) => getPath(url) === path).length;
}

function contractsKey(branchId: string) {
  return infiniteContractsQueryKeys.list({ branchId, section: "maternity" });
}

function ClientListProbe() {
  const { clients, hasData } = useInfiniteClients();
  if (!hasData) return null;
  return <output data-component="mobile_clients_list">{clients.length}</output>;
}

function Shell({ showClients = false }: { showClients?: boolean }) {
  return (
    <>
      <ContractsPrefetchCoordinator />
      {showClients && <ClientListProbe />}
    </>
  );
}

function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("ContractsPrefetchCoordinator", () => {
  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockBranchId = firstBranch;
    mockGet.mockReset().mockImplementation(async (url) => {
      switch (getPath(url)) {
        case "/clients":
          return {
            data: { data: [{ id: 1, name: "Synthetic client" }], total: 1, page: 1, limit: 50, totalPages: 1 },
          };
        case "/dashboard/due":
          return {
            data: {
              data: [], total: 0, page: 1, limit: 100, totalPages: 1,
              asOf: "2026-01-01",
              stats: {
                activeClients: 0, contractsNotSent: 0, contractsPendingSignature: 0,
                upcomingThisMonth: 0, upcomingNextMonth: 0,
              },
              counts: { starting: 0, ending: 0, total: 0 },
            },
          };
        default:
          throw new Error("Unexpected GET in prefetch test");
      }
    });
    mockGetAuthStatus.mockReset().mockResolvedValue(readyAuth);
    mockGetAllDocuments.mockReset().mockResolvedValue({
      documents: [], total_rows: 0, limit: 9, skip: 0, has_more: false,
    });
  });

  afterEach(() => {
    queryClient.clear();
  });

  it("loads clients only on list entry and reuses fresh data on revisit and shell remount", async () => {
    const { rerender } = render(<Shell />, { wrapper: Providers });
    await waitFor(() => expect(queryClient.getQueryData(contractsKey(firstBranch))).toBeDefined());
    const shell = getCount("/clients");

    rerender(<Shell showClients />);
    expect(await screen.findByRole("status")).toHaveTextContent("1");
    const firstListVisit = getCount("/clients");

    rerender(<Shell />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<Shell showClients />);
    expect(screen.getByRole("status")).toHaveTextContent("1");
    const listRevisit = getCount("/clients");

    rerender(null);
    await act(async () => rerender(<Shell showClients />));
    expect(screen.getByRole("status")).toHaveTextContent("1");
    const shellRemount = getCount("/clients");

    expect({ shell, firstListVisit, listRevisit, shellRemount }).toEqual({
      shell: 0, firstListVisit: 1, listRevisit: 1, shellRemount: 1,
    });
    expect(getCount("/dashboard/due")).toBe(1);
    expect(mockGetAuthStatus).toHaveBeenCalledTimes(2);
    expect(mockGetAllDocuments).toHaveBeenCalledTimes(1);
    expect(mockGetAllDocuments).toHaveBeenCalledWith(expect.objectContaining({ section: "maternity" }));
  });

  it("waits for a signed-in branch and retries contract prefetch after auth becomes ready on remount", async () => {
    mockBranchId = undefined;
    mockGetAuthStatus.mockResolvedValueOnce({ ...readyAuth, hasAppAuthToken: false });
    const { rerender } = render(<Shell />, { wrapper: Providers });
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockGetAuthStatus).not.toHaveBeenCalled();

    mockBranchId = firstBranch;
    await act(async () => rerender(<Shell />));
    expect(getCount("/dashboard/due")).toBe(1);
    expect(mockGetAuthStatus).toHaveBeenCalledTimes(1);
    expect(mockGetAllDocuments).not.toHaveBeenCalled();

    rerender(null);
    rerender(<Shell />);
    await waitFor(() => expect(queryClient.getQueryData(contractsKey(firstBranch))).toBeDefined());
    expect(getCount("/dashboard/due")).toBe(1);
    expect(mockGetAuthStatus).toHaveBeenCalledTimes(2);
    expect(mockGetAllDocuments).toHaveBeenCalledTimes(1);
  });

  it("prefetches for another branch and ignores the previous branch's late auth result", async () => {
    let finishFirstAuth: ((status: typeof readyAuth) => void) | undefined;
    mockGetAuthStatus.mockReturnValueOnce(new Promise((resolve) => { finishFirstAuth = resolve; }));

    const { rerender } = render(<Shell />, { wrapper: Providers });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(mockGetAuthStatus).toHaveBeenCalledTimes(1);
    expect(getCount("/dashboard/due")).toBe(1);
    await queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll(), refetchType: "none" });

    mockBranchId = secondBranch;
    rerender(<Shell />);
    await waitFor(() => expect(queryClient.getQueryData(contractsKey(secondBranch))).toBeDefined());
    expect(getCount("/dashboard/due")).toBe(2);

    await act(async () => { finishFirstAuth?.(readyAuth); });
    expect(queryClient.getQueryData(contractsKey(firstBranch))).toBeUndefined();
    expect(mockGetAllDocuments).toHaveBeenCalledTimes(1);

    mockBranchId = firstBranch;
    rerender(<Shell />);
    await waitFor(() => expect(queryClient.getQueryData(contractsKey(firstBranch))).toBeDefined());
    expect(mockGetAuthStatus).toHaveBeenCalledTimes(3);
    expect(mockGetAllDocuments).toHaveBeenCalledTimes(2);
    expect(getCount("/dashboard/due")).toBe(2);
  });
});
