import { fireEvent, render, screen, within } from "@testing-library/react";

import { useClient } from "@/hooks/useClients";
import { useDashboardDue, type DashboardDue } from "@/hooks/useDashboardStats";
import type { Client } from "@/lib/client/types";
import DashboardPage from "./page";

const mockReplace = jest.fn();
let mockSearchParams = new URLSearchParams();
jest.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ replace: mockReplace }),
  useSearchParams: () => mockSearchParams,
  redirect: jest.fn(),
}));
let mockDocumentJobs: Record<string, unknown> = {};
jest.mock("@/features/document-jobs/DocumentJobsProvider", () => {
  const actual = jest.requireActual("@/features/document-jobs/DocumentJobsProvider");
  return { ...actual, useDocumentJobs: () => ({ ...actual.useDocumentJobs(), ...mockDocumentJobs }) };
});
jest.mock("@/hooks/useDashboardStats", () => ({ useDashboardDue: jest.fn() }));
jest.mock("@/hooks/useClients", () => ({ useClient: jest.fn() }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "test" }) }));
// The panel keeps one frame for a requested client; its own copy is covered by ClientDetailPanel.unresolved.test,
// and its menu and dialogs by DashboardClientDetail.test.
const UNRESOLVED_COPY: Record<string, string> = {
  missing: "현재 지점에서 일치하는 고객을 찾을 수 없습니다",
  denied: "이 고객 정보를 볼 수 있는 권한이 없습니다",
};
jest.mock("@/components/app/dashboard/DashboardClientDetail", () => ({
  DashboardClientDetail: ({ client: selected, unresolved, onBookingConfirmed }: {
    client: Client | null;
    unresolved?: { state: string };
    onBookingConfirmed: (booking: Pick<Client, "id" | "bookingConfirmedAt" | "serviceStatus">) => void;
  }) => selected ? <div data-testid="selected-client" data-service-status={selected.serviceStatus} data-booking-confirmed-at={selected.bookingConfirmedAt}>
    <span>{selected.name} 상세</span>
    <button onClick={() => onBookingConfirmed({ id: selected.id, bookingConfirmedAt: "2026-10-13T00:00:00.000Z", serviceStatus: "waiting" })}>확정 응답 적용</button>
  </div> : <div data-testid="unresolved-client" data-state={unresolved?.state}>{UNRESOLVED_COPY[unresolved?.state ?? ""]}</div>,
}));
const client: Client = {
  id: 1, name: "캐시 고객", birthday: null, dueDate: null, birthDate: null,
  address: null, phone: null, primaryEmployee: null, secondaryEmployee: null,
  type: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
  startDate: null, endDate: null, careCenter: null, voucherClient: false,
  breastPump: false, serviceStatus: "active", eDocId: null, hasSigned: false,
  bookingConfirmedAt: null,
  documentStatus: null,
};

type DueQuery = ReturnType<typeof useDashboardDue>;
type ClientQuery = ReturnType<typeof useClient>;

function dashboardData(rows: Client[]): NonNullable<DueQuery["data"]> {
  const first: DashboardDue = {
    asOf: "2026-06-10",
    windowBusinessDays: 3,
    stats: { activeClients: rows.length, contractsNotSent: 0, contractsPendingSignature: 0, upcomingThisMonth: 0, upcomingNextMonth: 0 },
    counts: { starting: 0, ending: rows.length, total: rows.length },
    data: rows.map((row) => ({ ...row, due: { group: "ending", date: "2026-06-11", businessDaysLeft: 1 } })),
    total: rows.length, page: 1, limit: 50, totalPages: rows.length ? 1 : 0,
  };
  return { pages: [first], pageParams: [1] };
}

const refetch = jest.fn();
let state: {
  data: DueQuery["data"];
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
  isPaused?: boolean;
  refetch: typeof refetch;
};
let lookup: Partial<Omit<ClientQuery, "data">> & { data?: Client | "" };

const JOBS_CARD = '[data-component*="_stats_document-jobs"]';
const jobsStates = {
  pending: { summary: undefined, isSummaryLoading: true, total: 0, unresolvedCount: 0 },
  zero: { summary: { activeCount: 0, unresolvedCount: 0 }, isSummaryLoading: false, total: 0, unresolvedCount: 0 },
  active: { summary: { activeCount: 1, unresolvedCount: 0 }, isSummaryLoading: false, total: 1, unresolvedCount: 0 },
} as const;

function jobsCard(container: HTMLElement) {
  return container.querySelector(`[data-slot="document-jobs-trigger"]${JOBS_CARD}`) as HTMLElement;
}

function statValues(container: HTMLElement) {
  // The shared jobs card is not a statistic of this page; its own loading is covered separately.
  return Array.from(container.querySelectorAll('[data-slot="stat-mini-value"]'))
    .filter((node) => !node.closest('[data-component*="_stats_document-jobs"]'))
    .map((node) => node.textContent);
}

beforeEach(() => {
  mockReplace.mockReset();
  mockDocumentJobs = {};
  mockSearchParams = new URLSearchParams();
  refetch.mockReset();
  state = { data: undefined, isError: true, isLoading: false, isFetching: false, refetch };
  // Only the query fields consumed by this page are mocked; components render unchanged.
  jest.mocked(useDashboardDue).mockImplementation(() => state as unknown as DueQuery);
  lookup = { isPending: true, isLoading: true, fetchStatus: "fetching" };
  jest.mocked(useClient).mockReset().mockImplementation(() => lookup as ClientQuery);
});

describe("DashboardPage load failure", () => {
  it("patches the selected booking snapshot while cached list data remains unconfirmed", () => {
    state = { ...state, data: dashboardData([client]), isError: false };
    mockSearchParams = new URLSearchParams("clientId=1");
    render(<DashboardPage />);
    fireEvent.click(screen.getByRole("button", { name: "확정 응답 적용" }));
    expect(screen.getByTestId("selected-client")).toHaveAttribute("data-booking-confirmed-at", "2026-10-13T00:00:00.000Z");
    expect(screen.getByTestId("selected-client")).toHaveAttribute("data-service-status", "waiting");
    expect(screen.getByTestId("selected-client")).toHaveTextContent("캐시 고객 상세");
  });
  it("keeps paused unknown data loading without stripping a client deep link", () => {
    state = { ...state, isError: false, isPaused: true };
    mockSearchParams = new URLSearchParams("clientId=1");
    const { container } = render(<DashboardPage />);
    expect(statValues(container)).not.toContain("0");
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(screen.queryByText("3영업일 내 시작·종료 예정인 고객이 없습니다")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("keeps cached data visible during a paused refetch", () => {
    state = { ...state, data: dashboardData([client]), isError: false, isPaused: true };
    const { container } = render(<DashboardPage />);
    expect(statValues(container)).toEqual(["1", "0", "0"]);
    expect(screen.getByText("캐시 고객")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
  });

  it("keeps a paused deep link until the client lookup finishes without a client", () => {
    state = { ...state, isError: false, isPaused: true };
    lookup = { isPending: true, isPaused: true, fetchStatus: "paused" };
    mockSearchParams = new URLSearchParams("clientId=99");
    const { rerender } = render(<DashboardPage />);
    expect(mockReplace).not.toHaveBeenCalled();

    state = { ...state, data: dashboardData([]), isPaused: false };
    rerender(<DashboardPage />);
    expect(mockReplace).not.toHaveBeenCalled();

    lookup = { isSuccess: true, data: "", fetchStatus: "idle" };
    rerender(<DashboardPage />);
    // A finished lookup without a client reports no match; the requested link is kept.
    expect(screen.getByText("현재 지점에서 일치하는 고객을 찾을 수 없습니다")).toBeVisible();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("selects the listed client for a deep link without requesting its detail", () => {
    state = { ...state, data: dashboardData([client]), isError: false };
    mockSearchParams = new URLSearchParams("clientId=1");
    render(<DashboardPage />);
    expect(screen.getByTestId("selected-client")).toHaveTextContent("캐시 고객 상세");
    expect(useClient).toHaveBeenCalledWith(0);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("keeps the selected snapshot if its row disappears while the detail lookup is pending", () => {
    state = { ...state, data: dashboardData([client]), isError: false };
    mockSearchParams = new URLSearchParams("clientId=1");
    const { rerender } = render(<DashboardPage />);
    expect(screen.getByTestId("selected-client")).toHaveTextContent("캐시 고객 상세");

    state = { ...state, data: dashboardData([]) };
    rerender(<DashboardPage />);
    expect(useClient).toHaveBeenCalledWith(1);
    expect(screen.getByTestId("selected-client")).toHaveTextContent("캐시 고객 상세");
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("loads a deep linked client outside the list and uses its updated detail", () => {
    state = { ...state, data: dashboardData([client]), isError: false };
    mockSearchParams = new URLSearchParams("clientId=99");
    const { rerender } = render(<DashboardPage />);
    expect(useClient).toHaveBeenCalledWith(99);
    expect(screen.queryByTestId("selected-client")).not.toBeInTheDocument();

    lookup = { isSuccess: true, fetchStatus: "idle", data: { ...client, id: 99, name: "다른 고객" } };
    rerender(<DashboardPage />);
    expect(screen.getByTestId("selected-client")).toHaveTextContent("다른 고객 상세");

    lookup = { ...lookup, data: { ...client, id: 99, name: "갱신 고객" } };
    rerender(<DashboardPage />);
    expect(screen.getByTestId("selected-client")).toHaveTextContent("갱신 고객 상세");
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it.each([
    ["empty success", { isSuccess: true, data: "", fetchStatus: "idle" }, "현재 지점에서 일치하는 고객을 찾을 수 없습니다"],
    ["404", { isError: true, error: { response: { status: 404 } }, fetchStatus: "idle" }, "현재 지점에서 일치하는 고객을 찾을 수 없습니다"],
    ["403", { isError: true, error: { response: { status: 403 } }, fetchStatus: "idle" }, "이 고객 정보를 볼 수 있는 권한이 없습니다"],
  ])("keeps the requested link and reports why nothing is selectable after %s", (_label, result, message) => {
    mockSearchParams = new URLSearchParams("clientId=99&view=all");
    state = { ...state, data: dashboardData([]), isError: false };
    lookup = result as typeof lookup;

    render(<DashboardPage />);
    expect(screen.getByText(message)).toBeVisible();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByTestId("selected-client")).not.toBeInTheDocument();
  });

  it.each([
    ["500", { isError: true, error: { response: { status: 500 } }, fetchStatus: "idle" }],
    ["loading", { isPending: true, isLoading: true, fetchStatus: "fetching" }],
    ["paused", { isPending: true, isPaused: true, fetchStatus: "paused" }],
  ])("keeps a deep link while its lookup reports %s", (_label, result) => {
    mockSearchParams = new URLSearchParams("clientId=99");
    state = { ...state, data: dashboardData([]), isError: false };
    lookup = result as typeof lookup;

    render(<DashboardPage />);
    expect(useClient).toHaveBeenCalledWith(99);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByTestId("selected-client")).not.toBeInTheDocument();
  });

  it.each([
    ["fetching", { isFetching: true, fetchStatus: "fetching" }],
    ["paused", { isFetching: false, isPaused: true, fetchStatus: "paused" }],
  ] as const)("keeps an unavailable deep link while its refetch is %s", (_label, result) => {
    mockSearchParams = new URLSearchParams("clientId=99");
    state = { ...state, data: dashboardData([]), isError: false };
    lookup = { isSuccess: true, data: "", ...result };

    render(<DashboardPage />);
    expect(useClient).toHaveBeenCalledWith(99);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByTestId("selected-client")).not.toBeInTheDocument();
  });

  it.each(["", "0", "-1", "1.5", "abc"])("clears an invalid clientId %j without a lookup", (id) => {
    mockSearchParams = new URLSearchParams({ clientId: id });
    render(<DashboardPage />);
    expect(useClient).toHaveBeenCalledWith(0);
    expect(mockReplace).toHaveBeenCalledWith("/dashboard", { scroll: false });
    expect(screen.queryByTestId("selected-client")).not.toBeInTheDocument();
  });

  it("keeps the existing retry UI and shows unknown stats without cached data", () => {
    const { container } = render(<DashboardPage />);
    expect(screen.getByText("데이터를 불러올 수 없습니다")).toBeVisible();
    expect(screen.queryByText("3영업일 내 시작·종료 예정인 고객이 없습니다")).not.toBeInTheDocument();
    expect(statValues(container)).toEqual(["—", "—", "—"]);
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("renders successful empty data as empty with real zeroes and no alert", () => {
    state = { ...state, data: dashboardData([]), isError: false };
    const { container } = render(<DashboardPage />);
    expect(screen.getByText("3영업일 내 시작·종료 예정인 고객이 없습니다")).toBeVisible();
    expect(statValues(container)).toEqual(["0", "0", "0"]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("데이터를 불러올 수 없습니다")).not.toBeInTheDocument();
  });

  it("keeps cached rows and stats above a failed refetch and disables the inline retry in flight", () => {
    state = { ...state, data: dashboardData([client]), isError: false };
    const { container, rerender } = render(<DashboardPage />);
    state = { ...state, isError: true };
    rerender(<DashboardPage />);
    const alert = screen.getByRole("alert");
    const row = screen.getByText("캐시 고객");
    expect(alert).toHaveAttribute("data-size", "inline");
    expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(alert.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row).toBeVisible();
    expect(statValues(container)).toEqual(["1", "0", "0"]);
    expect(screen.queryByText("데이터를 불러올 수 없습니다")).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    state = { ...state, isFetching: true };
    rerender(<DashboardPage />);
    expect(within(screen.getByRole("alert")).getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
    expect(screen.getByText("캐시 고객")).toBeVisible();
  });

  it("keeps a cached empty result with an inline notice rather than a blocking error", () => {
    state = { ...state, data: dashboardData([]) };
    const { container } = render(<DashboardPage />);
    expect(screen.getByRole("alert")).toHaveAttribute("data-size", "inline");
    expect(screen.getByText("3영업일 내 시작·종료 예정인 고객이 없습니다")).toBeVisible();
    expect(statValues(container)).toEqual(["0", "0", "0"]);
  });

  it("keeps the existing loading state while a no-data retry is fetching", () => {
    state = { ...state, isError: false, isLoading: true, isFetching: true };
    const { container } = render(<DashboardPage />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("데이터를 불러올 수 없습니다")).not.toBeInTheDocument();
    expect(screen.queryByText("3영업일 내 시작·종료 예정인 고객이 없습니다")).not.toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });
});

describe("DashboardPage document jobs slot", () => {
  it("keeps the jobs card first and in place from pending to loaded while the stats follow only their own query", () => {
    state = { ...state, data: dashboardData([client]), isError: false };
    mockDocumentJobs = jobsStates.pending;
    const { container, rerender } = render(<DashboardPage />);
    const bar = container.querySelector('[data-slot="stats-bar"]') as HTMLElement;
    const card = jobsCard(container);

    expect(bar.firstElementChild).toBe(card);
    expect(card).toHaveAttribute("aria-busy", "true");
    expect(within(card).getByText("전자문서 처리중")).toBeVisible();
    // A pending jobs summary never makes the page's own stats wait.
    expect(statValues(container)).toEqual(["1", "0", "0"]);

    for (const next of [jobsStates.zero, jobsStates.active]) {
      mockDocumentJobs = next;
      rerender(<DashboardPage />);
      expect(jobsCard(container)).toBe(card);
      expect(bar.firstElementChild).toBe(card);
      expect(card).not.toHaveAttribute("aria-busy");
      expect(within(card).getByText("전자문서 처리중")).toBeVisible();
      expect(within(card).getByText(String(next.summary.activeCount))).toBeVisible();
      expect(statValues(container)).toEqual(["1", "0", "0"]);
    }
  });

  it("does not make the jobs card wait for the page stats", () => {
    mockDocumentJobs = jobsStates.zero;
    state = { ...state, isError: false, isPaused: true };
    const { container } = render(<DashboardPage />);
    expect(container.querySelector('[data-slot="stats-bar"]')?.firstElementChild).toBe(jobsCard(container));
    expect(jobsCard(container)).not.toHaveAttribute("aria-busy");
    expect(statValues(container)).not.toContain("0");
  });
});
