import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { dashboardQueryKeys, useDashboardDue, type DashboardDue } from "@/hooks/useDashboardStats";
import { useKoreaToday } from "@/hooks/useKoreaToday";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";
import DashboardPage from "./page";

jest.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
  redirect: jest.fn(),
}));
jest.mock("@/hooks/useDashboardStats", () => ({
  ...jest.requireActual("@/hooks/useDashboardStats"),
  useDashboardDue: jest.fn(),
}));
jest.mock("@/hooks/useKoreaToday", () => ({ useKoreaToday: jest.fn() }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/hooks/useClients", () => ({ useClient: jest.fn(() => ({})) }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "test" }) }));
jest.mock("@/components/app/dashboard/DashboardClientDetail", () => ({
  DashboardClientDetail: () => null,
}));

type DueRow = DashboardDue["data"][number];

function dueRow(id: number, name: string, due: DueRow["due"], overrides: Partial<Client> = {}): DueRow {
  return {
    id, name, due,
    birthday: null, dueDate: null, birthDate: null, address: null, phone: null,
    primaryEmployee: null, secondaryEmployee: null, type: null, duration: null,
    fullPrice: null, grant: null, actualPrice: null, careCenter: null, voucherClient: false,
    breastPump: false, eDocId: null, hasSigned: false, bookingConfirmedAt: null,
    documentStatus: null, serviceStatus: "waiting", startDate: null, endDate: null,
    ...overrides,
  };
}

const startsInTwoDays = dueRow(1, "시작이틀", { group: "starting", date: "2026-06-12", businessDaysLeft: 2 });
const startsToday = dueRow(3, "시작오늘", { group: "starting", date: "2026-06-10", businessDaysLeft: 0 });
const endsTomorrow = dueRow(7, "종료내일", { group: "ending", date: "2026-06-11", businessDaysLeft: 1 });

function duePage(data: DueRow[], overrides: Partial<DashboardDue> = {}): DashboardDue {
  const starting = data.filter(({ due }) => due.group === "starting").length;
  return {
    asOf: "2026-06-10",
    windowBusinessDays: 3,
    stats: { activeClients: 0, contractsNotSent: 0, contractsPendingSignature: 0, upcomingThisMonth: 0, upcomingNextMonth: 0 },
    counts: { starting, ending: data.length - starting, total: data.length },
    data, page: 1, limit: 50, total: data.length, totalPages: data.length ? 1 : 0,
    ...overrides,
  };
}

type DueQuery = ReturnType<typeof useDashboardDue>;
const fetchNextPage = jest.fn();

function mockDue(pages: DashboardDue[], overrides: Partial<DueQuery> = {}) {
  jest.mocked(useDashboardDue).mockReturnValue({
    data: { pages, pageParams: pages.map(({ page }) => page) },
    isLoading: false, isError: false, isFetching: false, isFetchingNextPage: false,
    hasNextPage: false, fetchNextPage, refetch: jest.fn(),
    ...overrides,
  } as DueQuery);
}

const PANEL = "desktop_dashboard_split_activities-panel_list-panel";
const ROW = `[data-component="${PANEL}_list_item"]`;

function rowTexts(container: HTMLElement, field: "title" | "subtitle") {
  return Array.from(container.querySelectorAll(`${ROW} [data-component="${PANEL}_list_item_content-${field}"]`), (node) => node.textContent);
}

function statValues(container: HTMLElement) {
  // The shared jobs card is not a statistic of this page; its own loading is covered separately.
  return Array.from(container.querySelectorAll('[data-slot="stat-mini-value"]'))
    .filter((node) => !node.closest('[data-component*="_stats_document-jobs"]'))
    .map((node) => node.textContent);
}

const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
let intersect: () => void;

beforeEach(() => {
  fetchNextPage.mockReset();
  jest.mocked(useDashboardDue).mockReset();
  jest.mocked(useKoreaToday).mockReturnValue(new Date("2026-06-10T03:00:00Z"));
  jest.mocked(api.get).mockReset();
  let sentinelVisible = false;
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: jest.fn((callback: IntersectionObserverCallback) => ({
      observe(target: Element) {
        intersect = () => {
          sentinelVisible = true;
          callback([{ isIntersecting: true, target } as IntersectionObserverEntry], {} as IntersectionObserver);
        };
        if (sentinelVisible) intersect();
      },
      disconnect: jest.fn(),
    })),
  });
});

afterEach(() => {
  if (originalObserver) {
    Object.defineProperty(globalThis, "IntersectionObserver", originalObserver);
  } else {
    Reflect.deleteProperty(globalThis, "IntersectionObserver");
  }
});

describe("DashboardPage due window", () => {
  it("renders rows and due labels in the order received", () => {
    mockDue([duePage([startsInTwoDays, startsToday, endsTomorrow])]);

    const { container } = render(<DashboardPage />);
    expect(rowTexts(container, "title")).toEqual(["시작이틀", "시작오늘", "종료내일"]);
    expect(rowTexts(container, "subtitle")).toEqual([
      "서비스 시작 2 영업일 남음",
      "서비스 시작 오늘",
      "서비스 종료 1 영업일 남음",
    ]);
    expect(screen.queryByText("곧 시작 예정")).not.toBeInTheDocument();
  });

  it("shows the date for a weekend start with no business days left", () => {
    const saturday = dueRow(5, "토요일 시작", { group: "starting", date: "2026-06-13", businessDaysLeft: 0 });
    mockDue([duePage([saturday], { asOf: "2026-06-12" })]);

    render(<DashboardPage />);
    expect(screen.getByText("서비스 시작 6/13(토)")).toBeVisible();
  });

  it("shows the remaining business days for a start three business days away", () => {
    const startsInThreeDays = dueRow(2, "시작사흘", { group: "starting", date: "2026-06-15", businessDaysLeft: 3 });
    mockDue([duePage([startsInThreeDays])]);

    const { container } = render(<DashboardPage />);
    expect(rowTexts(container, "subtitle")).toEqual(["서비스 시작 3 영업일 남음"]);
  });

  it("renders the refreshed due rows and start tile when the Korea day response changes", () => {
    const startsTomorrow = dueRow(2, "내일시작", { group: "starting", date: "2026-06-11", businessDaysLeft: 1 });
    mockDue([duePage([startsToday, startsTomorrow])]);

    const { container, rerender } = render(<DashboardPage />);
    expect(rowTexts(container, "title")).toEqual(["시작오늘", "내일시작"]);
    expect(rowTexts(container, "subtitle")).toEqual(["서비스 시작 오늘", "서비스 시작 1 영업일 남음"]);
    expect(statValues(container)[1]).toBe("2");

    mockDue([duePage([
      { ...startsTomorrow, due: { ...startsTomorrow.due, businessDaysLeft: 0 } },
    ], { asOf: "2026-06-11" })]);
    rerender(<DashboardPage />);

    expect(rowTexts(container, "title")).toEqual(["내일시작"]);
    expect(rowTexts(container, "subtitle")).toEqual(["서비스 시작 오늘"]);
    expect(statValues(container)[1]).toBe("1");
  });

  const contractBadge = {
    key: "contract_required", label: "계약서 필요", status: "terminated", tone: "danger", priority: 10,
  } satisfies NonNullable<Client["badges"]>[number];

  it.each<{ label: string; rows: DueRow[] }>([
    { label: "without active clients or contract badges in the rows", rows: [startsInTwoDays, startsToday] },
    {
      label: "with three active clients and two contract badges in the rows",
      rows: [
        { ...startsInTwoDays, serviceStatus: "active", badges: [contractBadge] },
        { ...startsToday, serviceStatus: "active", badges: [contractBadge] },
        { ...endsTomorrow, serviceStatus: "active", documentStatus: "completed" },
      ],
    },
  ])("shows the server's tile values $label", ({ rows }) => {
    const first = duePage(rows);
    mockDue([{
      ...first,
      stats: { ...first.stats, activeClients: 31, contractsNotSent: 4 },
      counts: { starting: 7, ending: 2, total: 9 },
    }]);

    const { container } = render(<DashboardPage />);
    expect(statValues(container)).toEqual(["31", "7", "4"]);
  });

  it("appends later pages in order and keeps the first occurrence of a repeated id", () => {
    const first = duePage([startsToday, startsInTwoDays], { totalPages: 2 });
    const second = duePage([{ ...startsInTwoDays, name: "중복 고객" }, endsTomorrow], {
      page: 2, totalPages: 2, asOf: "2026-06-09", counts: { starting: 9, ending: 1, total: 10 },
    });
    mockDue([first, second]);

    const { container } = render(<DashboardPage />);
    expect(rowTexts(container, "title")).toEqual(["시작오늘", "시작이틀", "종료내일"]);
    expect(rowTexts(container, "subtitle")[0]).toBe("서비스 시작 오늘");
    expect(statValues(container)[1]).toBe("2");
  });

  it("requests the next page once when the load-more sentinel is visible", () => {
    mockDue([duePage([startsToday], { totalPages: 2 })], { hasNextPage: true });

    render(<DashboardPage />);
    expect(IntersectionObserver).toHaveBeenCalledTimes(1);
    act(() => {
      intersect();
      intersect();
    });
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it("shows the refreshed tile and resumes pagination while the sentinel stays visible", async () => {
    const initial = duePage([startsToday], { totalPages: 2, counts: { starting: 7, ending: 1, total: 8 } });
    const refreshed = duePage([startsInTwoDays], { totalPages: 2, counts: { starting: 8, ending: 1, total: 9 } });
    const second = duePage([endsTomorrow], { page: 2, totalPages: 2 });
    let releaseRefresh!: (response: { data: DashboardDue }) => void;
    let releaseNextPage!: (response: { data: DashboardDue }) => void;
    const getDue = jest.mocked(api.get);
    getDue
      .mockResolvedValueOnce({ data: initial })
      .mockImplementationOnce(() => new Promise((resolve) => { releaseRefresh = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { releaseNextPage = resolve; }));
    jest.mocked(useDashboardDue).mockImplementation(
      jest.requireActual<typeof import("@/hooks/useDashboardStats")>("@/hooks/useDashboardStats").useDashboardDue,
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(<QueryClientProvider client={client}><DashboardPage /></QueryClientProvider>);
    await waitFor(() => expect(statValues(container)[1]).toBe("7"));

    await act(async () => {
      const refresh = client.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() });
      // Deliver the intersection before React has rendered the refetch state.
      intersect();
      expect(getDue).toHaveBeenCalledTimes(2);
      expect(screen.getByText("시작오늘")).toBeVisible();
      releaseRefresh({ data: refreshed });
      await refresh;
    });

    await waitFor(() => expect(statValues(container)[1]).toBe("8"));
    expect(rowTexts(container, "title")).toEqual(["시작이틀"]);
    await waitFor(() => expect(getDue).toHaveBeenNthCalledWith(3, "/dashboard/due", { params: { page: 2, limit: 50 }, transformRequest: [expect.any(Function)] }));

    await act(async () => { releaseNextPage({ data: second }); });
    await waitFor(() => expect(rowTexts(container, "title")).toEqual(["시작이틀", "종료내일"]));
    expect(statValues(container)[1]).toBe("8");
    expect(client.getQueryData(dashboardQueryKeys.due(50, "2026-06-10"))).toEqual({
      pages: [refreshed, second], pageParams: [1, 2],
    });
    expect(getDue.mock.calls.map(([, options]) => options?.params)).toEqual([
      { page: 1, limit: 50 }, { page: 1, limit: 50 }, { page: 2, limit: 50 },
    ]);
  });

  it("paginates the new Korea day while the previous day's next page is pending", async () => {
    const previousDay = "2026-06-10";
    const today = "2026-06-11";
    jest.mocked(useKoreaToday).mockReturnValue(new Date("2026-06-10T14:59:59Z"));
    const previousFirst = duePage([startsToday], { totalPages: 2 });
    const previousSecond = duePage([{ ...endsTomorrow, name: "이전 날짜 둘째 페이지" }], {
      page: 2, totalPages: 2,
    });
    const todayFirst = duePage([startsInTwoDays], {
      asOf: today, totalPages: 2, counts: { starting: 6, ending: 1, total: 7 },
    });
    const todaySecond = duePage([endsTomorrow], { asOf: today, page: 2, totalPages: 2 });
    let releasePreviousPage!: (response: { data: DashboardDue }) => void;
    const getDue = jest.mocked(api.get);
    getDue
      .mockResolvedValueOnce({ data: previousFirst })
      .mockImplementationOnce(() => new Promise((resolve) => { releasePreviousPage = resolve; }))
      .mockResolvedValueOnce({ data: todayFirst })
      .mockResolvedValueOnce({ data: todaySecond });
    jest.mocked(useDashboardDue).mockImplementation(
      jest.requireActual<typeof import("@/hooks/useDashboardStats")>("@/hooks/useDashboardStats").useDashboardDue,
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const dashboard = () => <QueryClientProvider client={client}><DashboardPage /></QueryClientProvider>;
    const { container, rerender } = render(dashboard());
    await screen.findByText("시작오늘");
    act(() => intersect());
    expect(getDue).toHaveBeenNthCalledWith(2, "/dashboard/due", { params: { page: 2, limit: 50 }, transformRequest: [expect.any(Function)] });

    jest.mocked(useKoreaToday).mockReturnValue(new Date("2026-06-10T15:00:00Z"));
    rerender(dashboard());
    await waitFor(() => expect(statValues(container)[1]).toBe("6"));
    expect(getDue).toHaveBeenNthCalledWith(3, "/dashboard/due", { params: { page: 1, limit: 50 }, transformRequest: [expect.any(Function)] });
    await waitFor(() => expect(getDue).toHaveBeenNthCalledWith(4, "/dashboard/due", { params: { page: 2, limit: 50 }, transformRequest: [expect.any(Function)] }));
    await waitFor(() => expect(rowTexts(container, "title")).toEqual(["시작이틀", "종료내일"]));
    const previousKey = dashboardQueryKeys.due(50, previousDay);
    expect(client.getQueryState(previousKey)?.fetchStatus).toBe("fetching");

    await act(async () => { releasePreviousPage({ data: previousSecond }); });
    await waitFor(() => expect(client.getQueryState(previousKey)?.fetchStatus).toBe("idle"));
    expect(getDue).toHaveBeenCalledTimes(4);
    expect(rowTexts(container, "title")).toEqual(["시작이틀", "종료내일"]);
    expect(statValues(container)[1]).toBe("6");
  });

  it("requests another page while the sentinel stays visible after a duplicate-only page", () => {
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      value: class {
        constructor(private readonly callback: IntersectionObserverCallback) {}

        observe(target: Element) {
          this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }

        disconnect() {}
      },
    });
    const first = duePage([startsToday, startsInTwoDays], { totalPages: 3 });
    const second = duePage([startsToday, startsInTwoDays], { page: 2, totalPages: 3 });
    mockDue([first], { hasNextPage: true });

    const { container, rerender } = render(<DashboardPage />);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);

    mockDue([first], { hasNextPage: true, isFetchingNextPage: true });
    rerender(<DashboardPage />);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);

    mockDue([first, second], { hasNextPage: true, isFetchingNextPage: false });
    rerender(<DashboardPage />);
    expect(fetchNextPage).toHaveBeenCalledTimes(2);
    expect(rowTexts(container, "title")).toEqual(["시작오늘", "시작이틀"]);
  });

  it("keeps rows and disables the sentinel after a page request fails", () => {
    mockDue([duePage([startsToday], { totalPages: 2 })], { hasNextPage: true, isError: true });

    render(<DashboardPage />);
    expect(screen.getByText("최신 정보를 불러오지 못했습니다")).toBeVisible();
    expect(screen.getByText("시작오늘")).toBeVisible();
    expect(IntersectionObserver).not.toHaveBeenCalled();
    expect(fetchNextPage).not.toHaveBeenCalled();
  });
});
