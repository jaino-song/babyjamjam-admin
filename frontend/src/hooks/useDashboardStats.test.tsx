import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Client } from "@/lib/client/types";
import { api } from "@/lib/api/client";
import { useKoreaToday } from "./useKoreaToday";
import { dashboardQueryKeys, useDashboardDue, useDashboardStats, type DashboardDue } from "./useDashboardStats";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("./useKoreaToday");

const data = (count: number) => ({ activeClients: 1, contractsNotSent: count, contractsPendingSignature: 0, upcomingThisMonth: 0, upcomingNextMonth: 0 });
const branch = (id: string) => { document.cookie = `selected_branch_id=${id}; path=/`; };
function setup() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return { client, wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> };
}
afterEach(() => { document.cookie = "selected_branch_id=; Max-Age=0; path=/"; jest.restoreAllMocks(); });
describe("useDashboardStats optional branch isolation", () => {
    it("preserves default callers and the stats invalidation prefix", async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => data(0) });
        const { wrapper, client } = setup();
        const { result } = renderHook(() => useDashboardStats(), { wrapper });
        await waitFor(() => expect(result.current.data?.contractsNotSent).toBe(0));
        expect(dashboardQueryKeys.stats()).toEqual(["dashboard", "stats"]);
        expect(client.getQueryData(dashboardQueryKeys.stats())).toEqual(data(0));
        expect(global.fetch).toHaveBeenCalledWith("/api/clients/stats");
    });
    it("waits for enabled auth and branch alignment and rechecks inside manual refetch", async () => {
        branch("a");
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => data(3) });
        const { wrapper } = setup();
        const { result, rerender } = renderHook(({ enabled, branchId }) => useDashboardStats({ enabled, branchId }), { wrapper, initialProps: { enabled: false, branchId: "a" } });
        expect(global.fetch).not.toHaveBeenCalled();
        await act(async () => { await result.current.refetch(); });
        expect(global.fetch).not.toHaveBeenCalled();
        rerender({ enabled: true, branchId: "b" });
        expect(result.current.data).toBeUndefined();
        expect(global.fetch).not.toHaveBeenCalled();
        rerender({ enabled: true, branchId: "a" });
        await waitFor(() => expect(result.current.data?.contractsNotSent).toBe(3));
        branch("b");
        await act(async () => { await result.current.refetch(); });
        expect(global.fetch).toHaveBeenCalledTimes(1);
        rerender({ enabled: true, branchId: "a" });
        expect(result.current.data).toBeUndefined();
    });
    it("separates branch caches and cannot display an old branch's delayed result", async () => {
        branch("a");
        let releaseA!: (response: unknown) => void;
        let releaseB!: (response: unknown) => void;
        global.fetch = jest.fn().mockImplementationOnce(() => new Promise((resolve) => { releaseA = resolve; })).mockImplementationOnce(() => new Promise((resolve) => { releaseB = resolve; }));
        const { wrapper, client } = setup();
        const { result, rerender } = renderHook(({ branchId }) => useDashboardStats({ branchId }), { wrapper, initialProps: { branchId: "a" } });
        await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
        branch("b");
        rerender({ branchId: "b" });
        await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
        await act(async () => { releaseA({ ok: true, json: async () => data(9) }); });
        expect(result.current.data).toBeUndefined();
        await act(async () => { releaseB({ ok: true, json: async () => data(0) }); });
        await waitFor(() => expect(result.current.data?.contractsNotSent).toBe(0));
        expect(client.getQueryData(dashboardQueryKeys.stats("a"))).toEqual(data(9));
        expect(client.getQueryData(dashboardQueryKeys.stats("b"))).toEqual(data(0));
        await act(async () => { await client.invalidateQueries({ queryKey: dashboardQueryKeys.stats(), refetchType: "none" }); });
        expect(client.getQueryState(dashboardQueryKeys.stats("a"))?.isInvalidated).toBe(true);
        expect(client.getQueryState(dashboardQueryKeys.stats("b"))?.isInvalidated).toBe(true);
    });
    it("exposes errors without inventing a zero", async () => {
        branch("a");
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 });
        const { wrapper } = setup();
        const { result } = renderHook(() => useDashboardStats({ branchId: "a" }), { wrapper });
        await waitFor(() => expect(result.current.isError).toBe(true));
        expect(result.current.data).toBeUndefined();
    });
});

function duePage(page: number, totalPages: number, asOf = "2026-06-10"): DashboardDue {
    const hasRows = totalPages > 0;
    const client = { id: page, name: `고객 ${asOf}` } as Client;
    return {
        asOf,
        windowBusinessDays: 3,
        stats: data(0),
        counts: { starting: hasRows ? 1 : 0, ending: 0, total: hasRows ? 1 : 0 },
        data: hasRows ? [{ ...client, due: { group: "starting", date: asOf, businessDaysLeft: 0 } }] : [],
        page,
        limit: 50,
        total: hasRows ? totalPages * 50 : 0,
        totalPages,
    };
}

describe("useDashboardDue", () => {
    const getDue = jest.mocked(api.get);

    beforeEach(() => {
        getDue.mockReset();
        jest.mocked(useKoreaToday).mockReturnValue(new Date("2026-06-09T15:00:00Z"));
    });

    it("caches dues under the overview prefix and the date in Korea", async () => {
        getDue.mockResolvedValue({ data: duePage(1, 1) });
        const { client, wrapper } = setup();
        const { result } = renderHook(useDashboardDue, { wrapper });

        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        const key = dashboardQueryKeys.due(50, "2026-06-10");
        expect(key).toEqual(["dashboard", "overview", "due", { limit: 50, day: "2026-06-10" }]);
        expect(key.slice(0, 2)).toEqual(dashboardQueryKeys.overviewAll());
        expect(client.getQueryData(key)).toEqual({ pages: [duePage(1, 1)], pageParams: [1] });
        expect(getDue).toHaveBeenCalledWith("/dashboard/due", { params: { page: 1, limit: 50 } });
    });

    it("fetches page + 1 and stops when page equals totalPages", async () => {
        getDue.mockResolvedValueOnce({ data: duePage(1, 2) }).mockResolvedValueOnce({ data: duePage(2, 2) });
        const { wrapper } = setup();
        const { result } = renderHook(useDashboardDue, { wrapper });
        await waitFor(() => expect(result.current.hasNextPage).toBe(true));

        await act(async () => { await result.current.fetchNextPage(); });

        expect(getDue).toHaveBeenNthCalledWith(2, "/dashboard/due", { params: { page: 2, limit: 50 } });
        await waitFor(() => expect(result.current.hasNextPage).toBe(false));
        expect(result.current.data?.pageParams).toEqual([1, 2]);
    });

    it("preserves the refreshed first page when pagination overlaps an in-flight refresh", async () => {
        const initial = { ...duePage(1, 2), counts: { starting: 7, ending: 0, total: 7 } };
        const refreshed = {
            ...duePage(1, 2, "2026-06-11"),
            stats: data(3),
            counts: { starting: 8, ending: 0, total: 8 },
        };
        const second = { ...refreshed, page: 2, data: duePage(2, 2, refreshed.asOf).data };
        let releaseRefresh!: (response: { data: DashboardDue }) => void;
        getDue
            .mockResolvedValueOnce({ data: initial })
            .mockImplementationOnce(() => new Promise((resolve) => { releaseRefresh = resolve; }))
            .mockResolvedValueOnce({ data: second });
        const { client, wrapper } = setup();
        const { result } = renderHook(useDashboardDue, { wrapper });
        await waitFor(() => expect(result.current.hasNextPage).toBe(true));

        const key = dashboardQueryKeys.due(50, "2026-06-10");
        let callsWhileRefreshing = 0;
        await act(async () => {
            const refresh = client.invalidateQueries({ queryKey: key });
            const nextPage = result.current.fetchNextPage();
            callsWhileRefreshing = getDue.mock.calls.length;
            releaseRefresh({ data: refreshed });
            await refresh;
            // The panel checks the sentinel again when the refresh settles.
            if ((await nextPage).hasNextPage) await result.current.fetchNextPage();
        });

        expect(client.getQueryData(key)).toEqual({ pages: [refreshed, second], pageParams: [1, 2] });
        expect(callsWhileRefreshing).toBe(2);
        expect(getDue.mock.calls.map(([, options]) => options?.params)).toEqual([
            { page: 1, limit: 50 }, { page: 1, limit: 50 }, { page: 2, limit: 50 },
        ]);
    });

    it("has no next page for an empty response with totalPages zero", async () => {
        getDue.mockResolvedValue({ data: duePage(1, 0) });
        const { wrapper } = setup();
        const { result } = renderHook(useDashboardDue, { wrapper });

        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(result.current.hasNextPage).toBe(false);
        expect(getDue).toHaveBeenCalledTimes(1);
    });

    it("requests the new Korea day and displays the previous rows until it arrives", async () => {
        const yesterday = duePage(1, 1);
        const today = duePage(1, 1, "2026-06-11");
        let releaseToday!: (response: { data: DashboardDue }) => void;
        getDue.mockResolvedValueOnce({ data: yesterday }).mockImplementationOnce(
            () => new Promise((resolve) => { releaseToday = resolve; }),
        );
        const { client, wrapper } = setup();
        const { result, rerender } = renderHook(useDashboardDue, { wrapper });
        await waitFor(() => expect(result.current.data?.pages).toEqual([yesterday]));

        jest.mocked(useKoreaToday).mockReturnValue(new Date("2026-06-10T15:00:00Z"));
        rerender();

        await waitFor(() => expect(getDue).toHaveBeenCalledTimes(2));
        expect(getDue).toHaveBeenNthCalledWith(2, "/dashboard/due", { params: { page: 1, limit: 50 } });
        expect(result.current.isLoading).toBe(false);
        expect(result.current.isPlaceholderData).toBe(true);
        expect(result.current.data?.pages).toEqual([yesterday]);

        await act(async () => { releaseToday({ data: today }); });
        await waitFor(() => expect(result.current.data?.pages).toEqual([today]));
        expect(result.current.isPlaceholderData).toBe(false);
        expect(client.getQueryData(dashboardQueryKeys.due(50, "2026-06-11"))).toEqual({ pages: [today], pageParams: [1] });
    });

    it("refetches the loaded pages when the overview prefix is invalidated", async () => {
        getDue.mockResolvedValueOnce({ data: duePage(1, 2) }).mockResolvedValueOnce({ data: duePage(2, 2) });
        const { client, wrapper } = setup();
        const { result } = renderHook(useDashboardDue, { wrapper });
        await waitFor(() => expect(result.current.hasNextPage).toBe(true));
        await act(async () => { await result.current.fetchNextPage(); });
        await waitFor(() => expect(result.current.data?.pageParams).toEqual([1, 2]));

        getDue.mockResolvedValueOnce({ data: duePage(1, 2) }).mockResolvedValueOnce({ data: duePage(2, 2) });
        await act(async () => { await client.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() }); });

        expect(getDue).toHaveBeenCalledTimes(4);
        expect(getDue).toHaveBeenNthCalledWith(3, "/dashboard/due", { params: { page: 1, limit: 50 } });
        expect(getDue).toHaveBeenNthCalledWith(4, "/dashboard/due", { params: { page: 2, limit: 50 } });
    });
});
