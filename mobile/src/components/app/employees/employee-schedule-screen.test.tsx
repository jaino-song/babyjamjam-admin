import { act, fireEvent, render, screen } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { useInfiniteClients } from "@/hooks/useInfiniteClients";
import { useClientDetailController } from "@/components/app/clients/client-detail-controller";
import { EmployeeScheduleScreen } from "./employee-schedule-screen";

jest.mock("@/hooks/useInfiniteClients", () => ({
  useInfiniteClients: jest.fn(),
}));

jest.mock("@/components/app/clients/client-detail-controller", () => ({
  useClientDetailController: jest.fn(),
}));

const mockedUseInfiniteClients = jest.mocked(useInfiniteClients);
const mockedUseClientDetailController = jest.mocked(useClientDetailController);

function makeClient(id: number, overrides: Partial<Client> = {}): Client {
  return {
    id,
    name: `고객 ${id}`,
    birthday: null,
    dueDate: null,
    birthDate: null,
    address: null,
    phone: null,
    primaryEmployee: { id: id + 100, name: `관리사 ${id}` },
    secondaryEmployee: null,
    type: null,
    duration: null,
    fullPrice: null,
    grant: null,
    actualPrice: null,
    startDate: null,
    endDate: null,
    careCenter: false,
    voucherClient: true,
    breastPump: false,
    serviceStatus: "active",
    bookingConfirmedAt: null,
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    ...overrides,
  };
}

function mockClients(clients: Client[], overrides: Record<string, unknown> = {}) {
  mockedUseInfiniteClients.mockReturnValue({
    allClients: clients,
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useInfiniteClients>);
}

describe("EmployeeScheduleScreen", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-09-16T09:00:00+09:00"));
    mockedUseClientDetailController.mockImplementation(({ client }) => ({
      detailClient: client ?? null,
      detail: client ? <section role="region" aria-label="고객 상세">{client.name}</section> : null,
      detailSheetTab: "basic",
      setDetailSheetTab: jest.fn(),
      isDetailRefreshing: false,
      detailRefreshError: false,
      retryDetail: jest.fn(),
      deleteModal: null,
      deleteTargetClientId: null,
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it("keeps the visible card, controls, calendar and agenda mounted as data arrives", () => {
    mockClients([], { isLoading: true, hasData: false, isFetching: true });
    const { container, rerender } = render(<EmployeeScheduleScreen />);
    const selectors = [
      '[data-slot="sliding-card"]',
      '[data-slot="stage"]',
      '[data-slot="list-pane"]',
      '[data-slot="schedule-content"]',
      '[data-slot="schedule-header"]',
      '[data-source-component="DetailTabPills"]',
      '[data-source-component="ListCard"]',
      '[data-slot="search-bar"]',
      '[data-slot="month-controls"]',
      '[data-slot="calendar-grid"]',
      '[data-slot="calendar-day"]',
      '[data-slot="selected-day-agenda"]',
      '[data-slot="schedule-entry-list"]',
    ];
    const nodes = selectors.map((selector) => container.querySelector(selector));
    nodes.forEach((node) => expect(node).toBeVisible());
    const count = container.querySelector('[data-slot="agenda-header"] [data-slot="schedule-count"]');
    expect(count).toBeVisible();
    expect(count).not.toHaveTextContent("0건");
    expect(screen.getByRole("heading", { name: "서비스 일정" })).toBeVisible();
    expect(screen.getByRole("button", { name: "달력" })).toBeVisible();
    expect(screen.getByRole("button", { name: "목록" })).toBeVisible();
    expect(screen.getByRole("button", { name: "다음 달" }).querySelector("svg")).toBeVisible();
    expect(container.querySelector('[data-slot="search-bar"] svg')).toBeVisible();
    expect(screen.getByRole("status", { name: "일정 로딩 중" })).toBeInTheDocument();
    expect(screen.queryByText("선택한 날짜의 일정이 없습니다.")).not.toBeInTheDocument();

    const client = makeClient(1, { startDate: "2026-09-16" });
    mockClients([client], { hasData: true, isFetching: true });
    rerender(<EmployeeScheduleScreen />);
    expect(screen.getByRole("button", { name: /고객 1/ })).toBeVisible();
    const row = screen.getByRole("button", { name: /고객 1/ });
    selectors.forEach((selector, index) => expect(container.querySelector(selector)).toBe(nodes[index]));

    mockClients([client, makeClient(2, { startDate: "2026-09-16" })], { hasData: true });
    rerender(<EmployeeScheduleScreen />);
    expect(screen.getByRole("button", { name: /고객 1/ })).toBe(row);
    expect(screen.getByRole("button", { name: /고객 2/ })).toBeVisible();
    expect(count).toHaveTextContent("2건");
    expect(screen.queryByRole("status", { name: "일정 로딩 중" })).not.toBeInTheDocument();
    selectors.forEach((selector, index) => expect(container.querySelector(selector)).toBe(nodes[index]));
  });

  it("places search on its own row above the month controls in both views", () => {
    mockClients([]);
    const { container } = render(<EmployeeScheduleScreen />);
    const search = screen.getByRole("textbox", { name: "고객 이름, 제공인력 검색" }).closest('[data-slot="search-bar"]');
    const toolbar = container.querySelector('[data-slot="schedule-toolbar"]');
    const monthControls = container.querySelector('[data-slot="month-controls"]');
    expect(search?.parentElement).toBe(toolbar);
    expect(search?.nextElementSibling).toBe(monthControls);
    expect(monthControls).not.toContainElement(search as HTMLElement);
    expect(search?.querySelector("svg")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "목록" }));
    expect(screen.getByRole("textbox", { name: "고객 이름, 제공인력 검색" }).closest('[data-slot="search-bar"]')?.parentElement).toHaveAttribute("data-slot", "schedule-toolbar");
    expect(container.querySelector('[data-slot="month-controls"]')).toBeNull();
  });

  it("shows the inclusive calendar, selected-day agenda, view toggle, and detail slide", () => {
    const client = makeClient(1, { startDate: "2026-09-18" });
    mockClients([client]);
    const { container } = render(<EmployeeScheduleScreen />);

    expect(screen.getByRole("button", { name: "달력" })).toHaveAttribute("aria-pressed", "true");
    const day = container.querySelector('[data-slot="calendar-day"][data-date="2026-09-18"]');
    expect(day).toBeInTheDocument();
    fireEvent.click(day!);
    expect(screen.getByText("고객 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /고객 1/ }));
    expect(screen.getByRole("region", { name: "고객 상세" })).toHaveTextContent("고객 1");
    expect(container.querySelector('[data-slot="sliding-card"]')).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "서비스 일정 목록으로 돌아가기" }));
    fireEvent.click(screen.getByRole("button", { name: "목록" }));
    expect(screen.getByRole("button", { name: /고객 1/ })).toBeInTheDocument();
  });

  it("filters by schedule kind and client search", () => {
    mockClients([
      makeClient(1, { startDate: "2026-09-18" }),
      makeClient(2, { endDate: "2026-09-20" }),
    ]);
    render(<EmployeeScheduleScreen />);

    fireEvent.click(screen.getByRole("button", { name: /서비스 종료/ }));
    expect(screen.getByRole("button", { name: "서비스 시작 1" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "목록" }));
    expect(screen.getByText("고객 2")).toBeInTheDocument();
    expect(screen.queryByText("고객 1")).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "고객 이름, 제공인력 검색" }), {
      target: { value: "고객 2" },
    });
    expect(screen.getByText("고객 2")).toBeInTheDocument();
  });

  it("keeps schedule entries beyond the first 50 clients", () => {
    const clients = Array.from({ length: 50 }, (_, index) => makeClient(index + 1));
    clients.push(makeClient(51, { startDate: "2026-09-19", name: "추가 일정 고객" }));
    mockClients(clients);
    render(<EmployeeScheduleScreen />);

    fireEvent.click(screen.getByRole("button", { name: "목록" }));
    expect(screen.getByText("추가 일정 고객")).toBeInTheDocument();
  });

  it("renders a retryable schedule error", () => {
    const refetch = jest.fn();
    mockClients([], { allClients: [], isLoading: false, isError: true, refetch });
    render(<EmployeeScheduleScreen />);

    expect(screen.getByRole("alert")).toHaveTextContent("일정을 불러오지 못했습니다");
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("treats a paused first load (offline) as loading, not as an empty schedule", () => {
    mockClients([], {
      allClients: [],
      isLoading: false,
      isPaused: true,
      hasData: false,
      isFetching: false,
    });
    render(<EmployeeScheduleScreen />);

    expect(screen.getByRole("status", { name: "일정 로딩 중" })).toBeInTheDocument();
    expect(screen.queryByText("조회 기간의 일정이 없습니다.")).not.toBeInTheDocument();
    expect(screen.queryByText("선택한 날짜의 일정이 없습니다.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the schedule and shows exactly one inline notice when a refetch fails over cached clients", () => {
    const refetch = jest.fn();
    mockClients([makeClient(1, { startDate: "2026-09-18" })], {
      isError: true,
      hasData: true,
      isFetching: false,
      refetch,
    });
    const { container } = render(<EmployeeScheduleScreen />);

    fireEvent.click(container.querySelector('[data-slot="calendar-day"][data-date="2026-09-18"]')!);
    expect(screen.getByRole("button", { name: /고객 1/ })).toBeInTheDocument();
    expect(screen.queryByText("일정을 불러오지 못했습니다")).not.toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("disables the notice retry while the refetch is in flight", () => {
    mockClients([makeClient(1, { startDate: "2026-09-18" })], {
      isError: true,
      hasData: true,
      isFetching: true,
    });
    render(<EmployeeScheduleScreen />);

    expect(screen.getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
  });

  it("shows the empty text and no alert after a successful load with no schedule", () => {
    mockClients([], { allClients: [], hasData: true, isPaused: false });
    render(<EmployeeScheduleScreen />);

    expect(screen.getByText("선택한 날짜의 일정이 없습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "일정 로딩 중" })).not.toBeInTheDocument();
  });

  it("shows the empty text and the notice when a refetch fails over a cached empty schedule", () => {
    mockClients([], { allClients: [], isError: true, hasData: true });
    render(<EmployeeScheduleScreen />);

    expect(screen.getByText("선택한 날짜의 일정이 없습니다.")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");
  });

  it("does not change what a paused refetch over cached clients renders", () => {
    mockClients([makeClient(1, { startDate: "2026-09-18" })], {
      isPaused: true,
      hasData: true,
    });
    const { container } = render(<EmployeeScheduleScreen />);

    fireEvent.click(container.querySelector('[data-slot="calendar-day"][data-date="2026-09-18"]')!);
    expect(screen.getByRole("button", { name: /고객 1/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "일정 로딩 중" })).not.toBeInTheDocument();
  });

  it("closes the selected schedule detail when the controller reports a deleted client", () => {
    const client = makeClient(1, { startDate: "2026-09-18" });
    mockClients([client]);
    render(<EmployeeScheduleScreen />);

    fireEvent.click(screen.getByRole("button", { name: /2026년 9월 18일/ }));
    fireEvent.click(screen.getByRole("button", { name: /고객 1/ }));
    expect(screen.getByRole("region", { name: "고객 상세" })).toBeInTheDocument();

    const latestControllerOptions = mockedUseClientDetailController.mock.calls.at(-1)?.[0];
    expect(latestControllerOptions?.onClientDeleted).toEqual(expect.any(Function));
    act(() => latestControllerOptions?.onClientDeleted?.(client.id));

    expect(screen.queryByRole("region", { name: "고객 상세" })).not.toBeInTheDocument();
  });

  it("selects October 1 and clears a September entry when navigating months", () => {
    const client = makeClient(1, { startDate: "2026-09-18" });
    mockClients([client]);
    const { container } = render(<EmployeeScheduleScreen />);

    fireEvent.click(container.querySelector('[data-slot="calendar-day"][data-date="2026-09-18"]')!);
    fireEvent.click(screen.getByRole("button", { name: /고객 1/ }));

    fireEvent.click(container.querySelector('button[aria-label="다음 달"]')!);

    const octoberFirst = container.querySelector(
      '[data-slot="calendar-day"][data-date="2026-10-01"]',
    );
    expect(octoberFirst).toHaveAttribute("aria-pressed", "true");
    const agenda = container.querySelector('[data-slot="selected-day-agenda"]');
    expect(agenda).toBeInTheDocument();
    expect(agenda).toHaveTextContent("10월 1일");
    expect(agenda).not.toHaveTextContent("고객 1");
  });
});
