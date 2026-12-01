import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { dashboardQueryKeys, useDashboardDue } from "../useDashboardDue";
import { useKoreaToday } from "../useKoreaToday";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("../useKoreaToday", () => ({ useKoreaToday: jest.fn() }));

const get = jest.mocked(api.get);
const koreaToday = jest.mocked(useKoreaToday);

const summary = {
  asOf: "2026-06-10",
  windowBusinessDays: 3,
  stats: {
    activeClients: 31,
    contractsNotSent: 4,
    contractsPendingSignature: 2,
    upcomingThisMonth: 8,
    upcomingNextMonth: 5,
  },
  counts: { starting: 2, ending: 1, total: 3 },
};

const row1 = { id: 1, name: "첫 고객", due: { group: "starting", date: "2026-06-12", businessDaysLeft: 2 } };
const row2 = { id: 2, name: "둘째 고객", due: { group: "starting", date: "2026-06-10", businessDaysLeft: 0 } };
const row3 = { id: 3, name: "셋째 고객", due: { group: "ending", date: "2026-06-11", businessDaysLeft: 1 } };

const pageOne = { data: { ...summary, data: [row1], page: 1, limit: 100, total: 3, totalPages: 1 } };

function renderDue() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, ...renderHook(useDashboardDue, { wrapper }) };
}

beforeEach(() => {
  get.mockReset();
  koreaToday.mockReturnValue(new Date("2026-06-09T15:00:00Z"));
});

it("requests all three pages in order, keeping the first summary and first copy of each id", async () => {
  get
    .mockResolvedValueOnce({ data: { ...pageOne.data, totalPages: 3 } })
    .mockResolvedValueOnce({
      data: {
        ...pageOne.data,
        asOf: "2026-06-11",
        stats: { ...summary.stats, activeClients: 72 },
        counts: { starting: 5, ending: 5, total: 10 },
        page: 2,
        data: [{ ...row1, name: "중복 고객" }, row2],
        totalPages: 3,
      },
    })
    .mockResolvedValueOnce({ data: { ...pageOne.data, page: 3, data: [row3], totalPages: 3 } });

  const { result, queryClient } = renderDue();

  await waitFor(() => expect(result.current.data).toEqual({
    asOf: summary.asOf, stats: summary.stats, counts: summary.counts, rows: [row1, row2, row3],
  }));
  const signal = get.mock.calls[0]?.[1]?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(get.mock.calls).toEqual([
    ["/dashboard/due", { params: { page: 1, limit: 100 }, signal }],
    ["/dashboard/due", { params: { page: 2, limit: 100 }, signal }],
    ["/dashboard/due", { params: { page: 3, limit: 100 }, signal }],
  ]);
  expect(dashboardQueryKeys.dueAll()).toEqual(["dashboard", "due"]);
  expect(queryClient.getQueryCache().findAll({ queryKey: dashboardQueryKeys.dueAll() }).map(({ queryKey }) => queryKey))
    .toEqual([["dashboard", "due", { day: "2026-06-10" }]]);
  expect(queryClient.getQueryCache().find({ queryKey: dashboardQueryKeys.due("2026-06-10") })?.options)
    .toMatchObject({ staleTime: 60_000 });
});

it("makes one request when the server returns zero pages", async () => {
  get.mockResolvedValueOnce({
    data: { ...pageOne.data, counts: { starting: 0, ending: 0, total: 0 }, data: [], total: 0, totalPages: 0 },
  });
  const { result } = renderDue();

  await waitFor(() => expect(result.current.data?.rows).toEqual([]));
  expect(get.mock.calls).toEqual([["/dashboard/due", { params: { page: 1, limit: 100 }, signal: expect.any(AbortSignal) }]]);
});

it("reports a page-two failure without publishing a partial result", async () => {
  const error = new Error("page two failed");
  get.mockResolvedValueOnce({ data: { ...pageOne.data, totalPages: 3 } }).mockRejectedValueOnce(error);
  const { result } = renderDue();

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error).toBe(error);
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(2);
});

it("does not request page three when cancelled after page one", async () => {
  const secondPage = { data: { ...pageOne.data, page: 2, data: [row2], totalPages: 3 } };
  let finishSecondPage = () => {};
  get
    .mockResolvedValueOnce({ data: { ...pageOne.data, totalPages: 3 } })
    .mockReturnValueOnce(new Promise<typeof pageOne>((resolve) => {
      finishSecondPage = () => resolve(secondPage);
    }))
    .mockResolvedValueOnce({ data: { ...pageOne.data, page: 3, data: [row3], totalPages: 3 } });
  const { queryClient } = renderDue();

  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await act(async () => {
    await queryClient.cancelQueries({ queryKey: ["dashboard", "due"] });
    finishSecondPage();
  });

  expect(get).toHaveBeenCalledTimes(2);
  expect(queryClient.getQueryData(dashboardQueryKeys.due("2026-06-10"))).toBeUndefined();
});

it("keeps the previous Korea day's rows while the new day's request is in flight", async () => {
  get.mockResolvedValueOnce(pageOne);
  const { result, rerender, queryClient } = renderDue();
  await waitFor(() => expect(result.current.data?.rows).toEqual([row1]));

  let resolveNewDay!: (response: typeof pageOne) => void;
  get.mockReturnValueOnce(new Promise((resolve) => { resolveNewDay = resolve; }));
  koreaToday.mockReturnValue(new Date("2026-06-10T15:00:00Z"));
  rerender();

  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(result.current.data?.rows).toEqual([row1]);
  expect(result.current.isFetching).toBe(true);
  expect(queryClient.getQueryState(dashboardQueryKeys.due("2026-06-11"))?.fetchStatus).toBe("fetching");

  act(() => resolveNewDay({ data: { ...pageOne.data, asOf: "2026-06-11", data: [row3] } }));
  await waitFor(() => expect(result.current.data).toMatchObject({ asOf: "2026-06-11", rows: [row3] }));
});

it("stops after 50 pages when the server reports more", async () => {
  get.mockResolvedValue({ data: { ...pageOne.data, totalPages: 99 } });
  const { result } = renderDue();

  await waitFor(() => expect(result.current.data?.rows).toEqual([row1]));
  expect(get).toHaveBeenCalledTimes(50);
  expect(get).toHaveBeenLastCalledWith("/dashboard/due", { params: { page: 50, limit: 100 }, signal: expect.any(AbortSignal) });
});
