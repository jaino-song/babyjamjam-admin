import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { useInfiniteContracts } from "@/hooks/useInfiniteContracts";
import { eformsignApi } from "@/services/api";

import { useClientDocumentSummary } from "./use-clients";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/services/api", () => ({ eformsignApi: { getAllDocuments: jest.fn() } }));

const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        {children}
    </QueryClientProvider>
);

beforeEach(() => { document.cookie = "selected_branch_id=a; path=/"; });
afterEach(() => { document.cookie = "selected_branch_id=; max-age=0; path=/"; });

it("reads which clients have documents that need attention", async () => {
    const summary = { counts: { review: 1, pending: 0, expired: 0 }, clients: [] };
    jest.mocked(api.get).mockResolvedValue({ data: summary });
    const { result } = renderHook(() => useClientDocumentSummary(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(summary));
});

it("treats a malformed summary as a failed load", async () => {
    jest.mocked(api.get).mockResolvedValue({ data: {} });
    const { result } = renderHook(() => useClientDocumentSummary(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
});

it("treats a malformed document page as a failed load instead of crashing the list", async () => {
    jest.mocked(eformsignApi.getAllDocuments).mockResolvedValue({} as never);
    const { result } = renderHook(() => useInfiniteContracts({ unlinked: "open" }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.documents).toEqual([]);
    expect(result.current.totalCount).toBe(0);
});
