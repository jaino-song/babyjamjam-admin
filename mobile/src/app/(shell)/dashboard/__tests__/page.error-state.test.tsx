import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

import DashboardPage from "../page";
import { dashboardQueryKeys, useDashboardDue, type DashboardDueData } from "@/hooks/useDashboardDue";
import { useQueryClient } from "@tanstack/react-query";
import { useClientMessageHistory } from "@/hooks/useClientMessageHistory";
import { ClientDetailContent } from "@/components/app/clients/client-detail";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";

jest.mock("@/hooks/useIssueContract", () => ({ useIssueContract: () => jest.fn() }));

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), redirect: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: jest.fn() }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "qa-user" }) }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useClients", () => ({
  useDeleteClient: () => ({}),
  clientQueryKeys: { detail: (id: number) => ["clients", "detail", id], lists: () => ["clients", "list"] },
}));
jest.mock("@/hooks/useDashboardDue", () => ({
  ...jest.requireActual("@/hooks/useDashboardDue"),
  useDashboardDue: jest.fn(),
}));
jest.mock("@/hooks/useClientMessageHistory", () => ({ useClientMessageHistory: jest.fn() }));
jest.mock("@/hooks/useListInfiniteScroll", () => ({ useListInfiniteScroll: () => ({ visibleCount: 8, isInitialLoad: true, hasMore: false }) }));
jest.mock("@/components/app/clients/ClientFormDialog", () => ({ ClientFormDialog: () => null }));
jest.mock("@/components/app/clients/client-detail", () => ({ ClientDetailContent: jest.fn(() => null) }));
jest.mock("@/components/app/ui/MobileTwoButtonModal", () => ({ MobileTwoButtonModal: jest.fn(() => null) }));
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({ MobileDetailSheet: ({ list, detail }: { list: ReactNode; detail: ReactNode }) => <>{list}{detail}</> }));

const dueQuery = jest.mocked(useDashboardDue);
const historyQuery = jest.mocked(useClientMessageHistory);
const detailContent = jest.mocked(ClientDetailContent);
const refetch = jest.fn();
const invalidateQueries = jest.fn();
const setQueryData = jest.fn();
const setQueriesData = jest.fn();
const emptyMessage = "3영업일 내 시작·종료 예정인 고객이 없습니다.";

const emptyDue: DashboardDueData = {
  asOf: "2026-06-10",
  stats: {
    activeClients: 0,
    contractsNotSent: 0,
    contractsPendingSignature: 0,
    upcomingThisMonth: 0,
    upcomingNextMonth: 0,
  },
  rows: [],
  counts: { total: 0, starting: 0, ending: 0 },
};
const cachedClient = {
  id: 1,
  name: "홍길동",
  serviceStatus: "active",
  endDate: "2026-06-10",
  due: { group: "ending", date: "2026-06-10", businessDaysLeft: 0 },
} as DashboardDueData["rows"][number];

const cachedDue: DashboardDueData = {
  ...emptyDue,
  rows: [cachedClient],
  counts: { total: 1, starting: 0, ending: 1 },
  stats: { ...emptyDue.stats, activeClients: 7, contractsNotSent: 1, contractsPendingSignature: 2 },
};

function mockDue(
  data: DashboardDueData | undefined,
  state: Partial<Pick<ReturnType<typeof useDashboardDue>, "isLoading" | "isError" | "isFetching" | "isPaused">> = {},
) {
  dueQuery.mockReturnValue({
    data,
    error: state.isError ? new Error("dashboard due load failed") : null,
    isLoading: false,
    isError: false,
    isFetching: false,
    isPaused: false,
    refetch,
    ...state,
  });
}

function tileValues() {
  return Array.from(document.querySelectorAll('[data-slot="stat-mini-value"]'), (tile) => tile.textContent);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useQueryClient).mockReturnValue({
    invalidateQueries, setQueryData, setQueriesData,
  } as unknown as ReturnType<typeof useQueryClient>);
  historyQuery.mockReturnValue({ notificationLogs: [], hasMore: false, isLoading: false, isError: false, isFetching: false, refetch: jest.fn() } as unknown as ReturnType<typeof useClientMessageHistory>);
  mockDue(emptyDue);
});

it("passes the full client deletion question to the dashboard modal", () => {
  mockDue(cachedDue);
  render(<DashboardPage />);
  fireEvent.click(screen.getByText(cachedClient.name));
  const props = detailContent.mock.lastCall?.[0];
  expect(props?.onDelete).toBeDefined();
  act(() => { props?.onDelete?.(cachedClient.id); });

  expect(jest.mocked(MobileTwoButtonModal).mock.lastCall?.[0]).toMatchObject({
    open: true,
    description: "삭제한 고객은 목록에서 사라지고 복구할 수 없어요. 고객을 삭제하시겠어요?",
  });
});

it("shows one first-load failure and unknown tile values, and recovers after retry", () => {
  mockDue(undefined, { isError: true });
  const { rerender } = render(<DashboardPage />);

  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("최근 현황을 불러오지 못했습니다.");
  expect(screen.getByRole("button", { name: /전체/ })).toHaveTextContent("—");
  expect(tileValues()).toEqual(["-", "-", "-", "-"]);
  expect(screen.queryByText(emptyMessage)).not.toBeInTheDocument();
  fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
  expect(refetch).toHaveBeenCalledTimes(1);

  mockDue(emptyDue);
  rerender(<DashboardPage />);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByText(emptyMessage)).toBeInTheDocument();
});

it("keeps the cached rows, chip counts and tile values with one inline retry notice", () => {
  mockDue(cachedDue, { isError: true });
  const { rerender } = render(<DashboardPage />);

  expect(tileValues()).toEqual(["7", "0", "2", "1"]);
  const row = screen.getByText(cachedClient.name);
  expect(screen.getByRole("button", { name: "전체 1" })).toBeInTheDocument();
  expect(screen.queryByText(emptyMessage)).not.toBeInTheDocument();
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
  expect(alert.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
  expect(refetch).toHaveBeenCalledTimes(1);

  mockDue(cachedDue, { isError: true, isFetching: true });
  rerender(<DashboardPage />);
  const retryButton = within(screen.getByRole("alert")).getByRole("button", { name: /다시 시도/ });
  expect(retryButton).toBeDisabled();
  fireEvent.click(retryButton);
  expect(refetch).toHaveBeenCalledTimes(1);
});

it("shows the rows and tile values with no alert after a successful load", () => {
  mockDue(cachedDue);
  render(<DashboardPage />);
  expect(screen.getByText(cachedClient.name)).toBeInTheDocument();
  expect(tileValues()).toEqual(["7", "0", "2", "1"]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it.each([
  { isLoading: true, isFetching: true },
  { isPaused: true },
])("shows skeleton tiles and chips with no data in state %j", (state) => {
  mockDue(undefined, state);
  const { container } = render(<DashboardPage />);

  expect(tileValues()).toEqual(["", "", "", ""]);
  expect(container.querySelectorAll(".mini-stat-skeleton")).toHaveLength(4);
  expect(container.querySelectorAll(".filter-pill-skeleton")).toHaveLength(3);
  expect(container.querySelector('[data-component$="_loading-skeleton"]')).not.toBeNull();
  expect(screen.getByRole("button", { name: "전체" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "시작 예정" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "종료 예정" })).toBeDisabled();
  expect(container.querySelectorAll('[data-slot="mini-stat-icon"] svg')).toHaveLength(4);
  expect(screen.queryByText(emptyMessage)).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps showing cached rows and tile values when a refetch is paused", () => {
  mockDue(cachedDue, { isPaused: true });
  render(<DashboardPage />);
  expect(screen.getByText(cachedClient.name)).toBeInTheDocument();
  expect(tileValues()).toEqual(["7", "0", "2", "1"]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps a cached empty result as a real empty state with zeros when a refetch fails", () => {
  mockDue(emptyDue, { isError: true });
  render(<DashboardPage />);
  expect(screen.getByText(emptyMessage)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "전체 0" })).toBeInTheDocument();
  expect(tileValues()).toEqual(["0", "0", "0", "0"]);
  expect(screen.getByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");
});

it("shows a successful empty result as an empty state with real zeros and no alert", () => {
  render(<DashboardPage />);
  expect(screen.getByText(emptyMessage)).toBeInTheDocument();
  for (const name of ["전체 0", "시작 예정 0", "종료 예정 0"]) {
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
  }
  expect(tileValues()).toEqual(["0", "0", "0", "0"]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

describe("client detail message history", () => {
  const openDetail = () => {
    mockDue(cachedDue);
    render(<DashboardPage />);
    fireEvent.click(screen.getByText(cachedClient.name));
  };
  const lastDetailProps = () => detailContent.mock.calls[detailContent.mock.calls.length - 1][0];

  it("opens the detail with the client object from the tapped row", () => {
    openDetail();
    expect(lastDetailProps().client).toBe(cachedClient);
  });

  it("keeps the detail cache up to date and invalidates the due query after a client edit", () => {
    openDetail();
    const updatedClient = { ...cachedClient, name: "홍길동 수정" };

    act(() => lastDetailProps().onClientUpdated?.(updatedClient));

    expect(lastDetailProps().client).toBe(updatedClient);
    expect(setQueryData).toHaveBeenCalledWith(expect.anything(), updatedClient);
    expect(setQueriesData).toHaveBeenCalledWith(expect.anything(), expect.any(Function));
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: dashboardQueryKeys.dueAll() });
  });

  it.each([
    { isPaused: true, hasData: false, isLoading: false, expected: true },
    { isPaused: true, hasData: true, isLoading: false, expected: false },
    { isPaused: false, hasData: false, isLoading: false, expected: false },
    { isPaused: false, hasData: false, isLoading: true, expected: true },
  ])("passes the notification loading state for %j", ({ expected, ...state }) => {
    historyQuery.mockReturnValue({ notificationLogs: [], hasMore: false, isError: false, isFetching: false, refetch: jest.fn(), ...state } as unknown as ReturnType<typeof useClientMessageHistory>);
    openDetail();
    expect(lastDetailProps().isNotificationLogsLoading).toBe(expected);
  });

  it("tells the detail its retry is in flight while the history query is fetching", () => {
    historyQuery.mockReturnValue({ notificationLogs: [], hasMore: false, isLoading: false, isError: true, isFetching: true, refetch: jest.fn() } as unknown as ReturnType<typeof useClientMessageHistory>);
    openDetail();
    expect(lastDetailProps().isNotificationLogsRetrying).toBe(true);
  });

  it("does not mark the retry in flight when the history query is idle", () => {
    openDetail();
    expect(lastDetailProps().isNotificationLogsRetrying).toBe(false);
  });
});
