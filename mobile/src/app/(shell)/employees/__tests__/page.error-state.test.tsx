import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

import EmployeesPage from "../page";
import {
  useDeleteEmployee,
  useEmployeeActiveClients,
  useEmployeeWorkHistory,
  useToggleEmployeeOpenStatus,
  type Employee,
  type EmployeeWorkHistoryEntry,
} from "@/hooks/useEmployees";
import { useInfiniteEmployees } from "@/hooks/useInfiniteEmployees";
import { GROUPS } from "@/lib/employee/list-helpers";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";

const mockRefetchWorkHistory = jest.fn();
const mockFetchNextPage = jest.fn();

jest.mock("@/hooks/useInfiniteEmployees", () => ({
  useInfiniteEmployees: jest.fn(),
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { role: "user", branchRole: "manager" },
    isPending: false,
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useDeleteEmployee: jest.fn(),
  useEmployeeActiveClients: jest.fn(),
  useEmployeeWorkHistory: jest.fn(),
  useToggleEmployeeOpenStatus: jest.fn(),
}));

jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: () => null,
}));

jest.mock("@/components/app/ui/MobileTwoButtonModal", () => ({
  MobileTwoButtonModal: jest.fn(() => null),
}));

jest.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
    <button type="button" onClick={onClick}>{children}</button>
  ),
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

jest.mock("@/components/app/v3", () => ({
  ListEmptyState: ({ message }: { message: string }) => <div>{message}</div>,
}));

jest.mock("@/components/app/mobile-redesign/primitives", () => ({
  Badge: ({ label }: { label: string }) => <span>{label}</span>,
  ListCard: ({ children, count, filters, onFilterChange }: {
    children: ReactNode;
    count?: ReactNode;
    filters: Array<{ label: string; count: ReactNode }>;
    onFilterChange?: (label: string) => void;
  }) => (
    <section>
      <span data-testid="list-card-header-count">{count}</span>
      <div data-testid="list-card-filters">
        {filters.map((filter) => (
          <button key={filter.label} type="button" onClick={() => onFilterChange?.(filter.label)}>
            {filter.label} {filter.count}
          </button>
        ))}
      </div>
      {children}
    </section>
  ),
  ListCountSkeleton: () => <span>로딩 중</span>,
  ListItemRow: ({ name, onClick }: { name: string; onClick: () => void }) => (
    <button type="button" onClick={onClick}>{name}</button>
  ),
  ListLoadMoreButton: () => null,
  ListLoadMoreSentinel: () => null,
  ListRowsSkeleton: () => <div>로딩 중</div>,
}));

jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  DetailTabPills: ({
    tabs,
    onTabChange,
  }: {
    tabs: Array<{ id: string; label: string }>;
    onTabChange: (id: string) => void;
  }) => (
    <div>
      {tabs.map((tab) => (
        <button key={tab.id} type="button" onClick={() => onTabChange(tab.id)}>
          {tab.label}
        </button>
      ))}
    </div>
  ),
  DocRow: ({ title, meta, badge }: { title: string; meta: string; badge: string }) => (
    <div>
      <span>{title}</span>
      <span>{meta}</span>
      <span>{badge}</span>
    </div>
  ),
  DocRowsSkeleton: () => <div>로딩 중</div>,
  InfoCard: ({ children, title }: { children: ReactNode; title: string }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
  InfoRow: ({ label, value }: { label: string; value: ReactNode }) => (
    <div>{label}: {value}</div>
  ),
  MobileDetailHeader: ({ title, menu }: { title: string; menu?: ReactNode }) => <><h1>{title}</h1>{menu}</>,
  MobileDetailPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  MobileDetailSheet: ({ list, detail }: { list: ReactNode; detail: ReactNode }) => (
    <div>{list}{detail}</div>
  ),
  MobileSearchBar: () => null,
  MobileDetailTabPanel: ({
    activeTab,
    tabId,
    children,
  }: {
    activeTab: string;
    tabId: string;
    children: ReactNode;
  }) => activeTab === tabId ? <section>{children}</section> : null,
}));

jest.mock("@/components/ui/skeleton", () => ({
  Skeleton: () => <span>로딩 중</span>,
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: jest.fn() }),
}));

jest.mock("@/hooks/useListInfiniteScroll", () => ({
  useListInfiniteScroll: () => ({
    visibleCount: 10,
    isInitialLoad: false,
    hasMore: false,
    sentinelRef: jest.fn(),
    scrollContainerRef: { current: null },
    loadMore: jest.fn(),
  }),
}));

jest.mock("@/lib/i18n/translations", () => ({
  t: (locale: "ko" | "en", key: string) => key.startsWith("employees.delete-confirm.")
    ? jest.requireActual("@/lib/i18n/translations").t(locale, key)
    : "알 수 없음",
}));

const mockedUseInfiniteEmployees = jest.mocked(useInfiniteEmployees);
const mockedUseDeleteEmployee = jest.mocked(useDeleteEmployee);
const mockedUseEmployeeActiveClients = jest.mocked(useEmployeeActiveClients);
const mockedUseEmployeeWorkHistory = jest.mocked(useEmployeeWorkHistory);
const mockedUseToggleEmployeeOpenStatus = jest.mocked(useToggleEmployeeOpenStatus);

const employee: Employee = {
  id: 7,
  name: "홍길동",
  workArea: ["gangnam"],
  phone: "01012345678",
  grade: "A",
  openToNextWork: true,
  registeredDate: "2026-08-27T00:00:00.000Z",
  status: "available",
};

const historyEntry: EmployeeWorkHistoryEntry = {
  scheduleId: 22,
  clientId: 11,
  clientName: "박서연",
  role: "secondary",
  startDate: "2025-01-01",
  endDate: "2025-06-30",
  status: "replaced",
};

function makeWorkHistoryResult(overrides: Record<string, unknown> = {}) {
  return {
    history: [],
    isLoading: false,
    isError: false,
    refetch: mockRefetchWorkHistory,
    hasNextPage: false,
    fetchNextPage: mockFetchNextPage,
    isFetchingNextPage: false,
    ...overrides,
  } as unknown as ReturnType<typeof useEmployeeWorkHistory>;
}

function renderPage() {
  mockedUseInfiniteEmployees.mockReturnValue({
    allEmployees: [employee],
    filteredEmployees: [employee],
    isLoading: false,
  } as unknown as ReturnType<typeof useInfiniteEmployees>);
  mockedUseEmployeeActiveClients.mockReturnValue({
    data: [],
    isLoading: false,
  } as unknown as ReturnType<typeof useEmployeeActiveClients>);
  mockedUseDeleteEmployee.mockReturnValue({
    mutateAsync: jest.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof useDeleteEmployee>);
  mockedUseToggleEmployeeOpenStatus.mockReturnValue({
    mutate: jest.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof useToggleEmployeeOpenStatus>);

  const view = render(<EmployeesPage />);
  fireEvent.click(screen.getByRole("button", { name: employee.name }));
  fireEvent.click(screen.getByRole("button", { name: "근무 내역" }));
  return view;
}

describe("EmployeesPage work history query states", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedUseEmployeeWorkHistory.mockReturnValue(makeWorkHistoryResult());
  });

  it("passes the full provider deletion question to the modal", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    expect(jest.mocked(MobileTwoButtonModal).mock.lastCall?.[0]).toMatchObject({
      open: true,
      description: "삭제한 제공인력은 목록에서 사라져요. 제공인력을 삭제하시겠어요?",
    });
  });

  it("keeps cached history rows visible and offers a polite retry after refetch failure", () => {
    mockedUseEmployeeWorkHistory.mockReturnValue(
      makeWorkHistoryResult({
        history: [historyEntry],
        isError: true,
      }),
    );

    renderPage();

    expect(screen.getByText(historyEntry.clientName)).toBeInTheDocument();
    expect(screen.queryByText("근무 내역을 불러오지 못했어요")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveAttribute(
      "data-component",
      "mobile_employees_detail-panel_info-card-4_cached-data-error",
    );
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");

    fireEvent.click(screen.getByRole("button", { name: "근무 내역 다시 시도" }));

    expect(mockRefetchWorkHistory).toHaveBeenCalledTimes(1);
  });

  it("keeps the blocking error fallback for an empty initial failure", () => {
    mockedUseEmployeeWorkHistory.mockReturnValue(
      makeWorkHistoryResult({ isError: true }),
    );

    renderPage();

    expect(screen.getByText("근무 내역을 불러오지 못했어요")).toBeInTheDocument();
    expect(screen.getByText("잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("updates an open detail from fresh employees even when an edit removes the search match", () => {
    const view = renderPage();
    const updated = { ...employee, name: "수정된 제공인력", workArea: ["인천 남동구", "인천 연수구"] };
    mockedUseInfiniteEmployees.mockReturnValue({
      allEmployees: [updated],
      filteredEmployees: [],
      isLoading: false,
    } as unknown as ReturnType<typeof useInfiniteEmployees>);

    view.rerender(<EmployeesPage />);

    expect(screen.getByRole("heading", { name: updated.name, level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: employee.name, level: 1 })).not.toBeInTheDocument();
    expect(screen.getByText("근무 내역이 없습니다.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "제공인력 정보" }));
    expect(screen.getByText(/근무 지역:.*인천 남동구.*인천 연수구/)).toBeInTheDocument();
  });
});

describe("EmployeesPage list load states", () => {
  const refetch = jest.fn();
  function setList(rows: Employee[], isError = false, isFetching = false, isLoading = false) {
    mockedUseInfiniteEmployees.mockReturnValue({
      allEmployees: rows, filteredEmployees: rows, isLoading, isError, isFetching, refetch,
    } as unknown as ReturnType<typeof useInfiniteEmployees>);
  }
  beforeEach(() => {
    jest.clearAllMocks();
    mockedUseDeleteEmployee.mockReturnValue({ mutateAsync: jest.fn(), isPending: false } as unknown as ReturnType<typeof useDeleteEmployee>);
  });

  it("retries a failed first load without claiming zero employees, then recovers", () => {
    setList([], true);
    const view = render(<EmployeesPage />);
    expect(screen.getByRole("alert")).toHaveAttribute("data-size", "panel");
    expect(screen.getByText("불러오지 못했습니다")).toBeInTheDocument();
    expect(screen.queryByText("등록된 제공인력이 없습니다.")).not.toBeInTheDocument();
    expect(screen.getByTestId("list-card-header-count")).not.toHaveTextContent("0명");
    const pills = within(screen.getByTestId("list-card-filters")).getAllByRole("button");
    expect(pills).toHaveLength(4);
    for (const pill of pills) {
      expect(pill).not.toHaveTextContent("0");
      expect(pill).toBeEnabled();
    }
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    setList([employee]);
    view.rerender(<EmployeesPage />);
    expect(screen.getByRole("button", { name: employee.name })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows empty text only for a successful empty load", () => {
    setList([]);
    render(<EmployeesPage />);
    expect(screen.getByText("등록된 제공인력이 없습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByTestId("list-card-header-count")).toHaveTextContent("0명");
    expect(screen.getByRole("button", { name: "전체 0" })).toBeInTheDocument();
    for (const group of GROUPS) {
      expect(screen.getByRole("button", { name: `${group.title} 0` })).toBeInTheDocument();
    }
  });

  it("keeps cached rows with an inline retry notice above them", () => {
    setList([employee], true);
    render(<EmployeesPage />);
    const alert = screen.getByRole("alert");
    const row = screen.getByRole("button", { name: employee.name });
    expect(alert).toHaveAttribute("data-size", "inline");
    expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(alert.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("list-card-header-count")).toHaveTextContent("1명");
    expect(screen.getByRole("button", { name: "전체 1" })).toBeInTheDocument();
    for (const group of GROUPS) {
      const count = group.key === employee.status ? 1 : 0;
      expect(screen.getByRole("button", { name: `${group.title} ${count}` })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("disables cached-data retry while fetching without hiding rows", () => {
    setList([employee], true, true);
    render(<EmployeesPage />);
    expect(screen.getByRole("button", { name: employee.name })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
  });

  it("keeps the existing loading state before the first result", () => {
    setList([], false, true, true);
    render(<EmployeesPage />);
    expect(screen.getAllByText("로딩 중").length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("등록된 제공인력이 없습니다.")).not.toBeInTheDocument();
  });
});
