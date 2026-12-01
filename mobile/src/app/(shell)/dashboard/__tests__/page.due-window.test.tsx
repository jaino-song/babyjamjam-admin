import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

import DashboardPage from "../page";
import { useDashboardAnalytics } from "@/hooks/useDashboardAnalytics";
import { useInfiniteClients } from "@/hooks/useInfiniteClients";
import type { Client } from "@/lib/client/types";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), redirect: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "qa-user" }) }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/useIssueContract", () => ({ useIssueContract: () => jest.fn() }));
jest.mock("@/hooks/useClients", () => ({
  clientQueryKeys: { detail: jest.fn(), lists: jest.fn() },
  useDeleteClient: () => ({}),
}));
jest.mock("@/hooks/useInfiniteClients", () => ({ useInfiniteClients: jest.fn() }));
jest.mock("@/hooks/useDashboardAnalytics", () => ({ useDashboardAnalytics: jest.fn() }));
jest.mock("@/hooks/useClientMessageHistory", () => ({ useClientMessageHistory: () => ({ notificationLogs: [] }) }));
jest.mock("@/hooks/useListInfiniteScroll", () => ({
  useListInfiniteScroll: () => ({ visibleCount: 8, hasMore: false }),
}));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/components/app/clients/ClientFormDialog", () => ({ ClientFormDialog: () => null }));
jest.mock("@/components/app/clients/client-detail", () => ({ ClientDetailContent: () => null }));
jest.mock("@/components/app/ui/MobileTwoButtonModal", () => ({ MobileTwoButtonModal: () => null }));
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  MobileDetailSheet: ({ list }: { list: ReactNode }) => <>{list}</>,
}));

const clientsQuery = jest.mocked(useInfiniteClients);
const analyticsQuery = jest.mocked(useDashboardAnalytics);
const filtersSelector = '[data-component="mobile_dashboard_page_content_list-card_filters"]';

function client(fields: Pick<Client, "id" | "name" | "serviceStatus" | "startDate" | "endDate"> & Partial<Client>): Client {
  return {
    birthday: null,
    dueDate: null,
    birthDate: null,
    address: null,
    phone: null,
    primaryEmployee: null,
    secondaryEmployee: null,
    type: "A통합1형",
    duration: null,
    fullPrice: null,
    grant: null,
    actualPrice: null,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    bookingConfirmedAt: null,
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    ...fields,
  };
}

const startsToday = client({
  id: 6, name: "시작오늘", serviceStatus: "waiting", startDate: "2026-06-10", endDate: "2026-07-10",
});

const clients = [
  client({ id: 1, name: "시작삼일", serviceStatus: "waiting", startDate: "2026-06-15", endDate: "2026-07-10" }),
  client({ id: 2, name: "시작나흘", serviceStatus: "waiting", startDate: "2026-06-16", endDate: "2026-07-10" }),
  client({ id: 3, name: "종료오늘", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-10" }),
  client({ id: 4, name: "종료나흘", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-16" }),
  client({
    id: 5, name: "조치필요", serviceStatus: "active", startDate: "2026-05-01", endDate: "2026-07-30",
    actionRequired: { reason: "발송 필요", priority: 3 },
  }),
  startsToday,
  client({ id: 7, name: "종료내일", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-11" }),
  client({ id: 8, name: "완료", serviceStatus: "completed", startDate: "2026-06-11", endDate: "2026-06-11" }),
];

function mockClientList(
  allClients: Client[],
  state: Partial<Pick<ReturnType<typeof useInfiniteClients>, "hasData" | "isLoading" | "isError">> = {},
) {
  clientsQuery.mockReturnValue({
    allClients,
    hasData: true,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
    ...state,
  } as unknown as ReturnType<typeof useInfiniteClients>);
}

function startTile() {
  return screen.getByText("3일 내 시작 예정").closest<HTMLElement>('[data-slot="stat-mini"]')!;
}

function expectStartCount(value: string) {
  expect(startTile().querySelector('[data-slot="stat-mini-value"]')?.textContent).toBe(value);
}

function filterChips() {
  return within(document.querySelector<HTMLElement>(filtersSelector)!).getAllByRole("button");
}

function visibleRows() {
  return Array.from(document.querySelectorAll(".list-item"), (row) => [
    row.querySelector(".list-name")?.textContent,
    row.querySelector(".dday")?.textContent,
  ]);
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-06-10T03:00:00Z"));
  mockClientList(clients);
  analyticsQuery.mockReturnValue({
    data: {
      activeClients: 5,
      contractsNotSent: 1,
      contractsPendingSignature: 2,
      upcomingThisMonth: 40,
      upcomingNextMonth: 0,
      upcomingWithinWeek: 9,
    },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useDashboardAnalytics>);
});

afterEach(() => {
  jest.useRealTimers();
});

it("shows exactly the qualifying clients, due text and counts in each filter", () => {
  render(<DashboardPage />);

  const chips = filterChips();
  const [all, upcoming, ending] = chips;
  expect(chips.map((chip) => chip.textContent)).toEqual(["전체 4", "시작 예정 2", "종료 예정 2"]);
  expect(screen.queryByText("조치 필요")).not.toBeInTheDocument();
  expect(screen.queryByText("7일 내 시작 예정")).not.toBeInTheDocument();
  expectStartCount("2");
  expect(within(startTile()).queryByText(/^(9|40)$/)).not.toBeInTheDocument();

  fireEvent.click(upcoming);
  expect(visibleRows()).toEqual([
    ["시작오늘", "서비스 시작 오늘"],
    ["시작삼일", "서비스 시작 3 영업일 남음"],
  ]);

  fireEvent.click(ending);
  expect(visibleRows()).toEqual([
    ["종료오늘", "서비스 종료 오늘"],
    ["종료내일", "서비스 종료 1 영업일 남음"],
  ]);

  fireEvent.click(all);
  expect(visibleRows()).toEqual([
    ["시작오늘", "서비스 시작 오늘"],
    ["시작삼일", "서비스 시작 3 영업일 남음"],
    ["종료오늘", "서비스 종료 오늘"],
    ["종료내일", "서비스 종료 1 영업일 남음"],
  ]);
});

it("refreshes the due rows, filter counts and start tile at Korea midnight", () => {
  jest.setSystemTime(new Date("2026-06-10T14:59:00Z"));
  mockClientList([
    { ...startsToday, name: "오늘시작" },
    { ...startsToday, id: 9, name: "내일시작", startDate: "2026-06-11" },
  ]);

  render(<DashboardPage />);
  expect(filterChips().map((chip) => chip.textContent)).toEqual(["전체 2", "시작 예정 2", "종료 예정 0"]);
  expect(visibleRows()).toEqual([
    ["오늘시작", "서비스 시작 오늘"],
    ["내일시작", "서비스 시작 1 영업일 남음"],
  ]);
  expectStartCount("2");

  act(() => {
    jest.advanceTimersByTime(2 * 60 * 1000);
  });

  expect(visibleRows()).toEqual([["내일시작", "서비스 시작 오늘"]]);
  expect(filterChips().map((chip) => chip.textContent)).toEqual(["전체 1", "시작 예정 1", "종료 예정 0"]);
  expectStartCount("1");
});

it("shows an unknown start count and three skeleton chips while the list is pending", () => {
  mockClientList([], { hasData: false, isLoading: true });
  render(<DashboardPage />);

  expectStartCount("-");
  const skeletons = document.querySelectorAll(`${filtersSelector} button[data-loading="true"]`);
  expect(Array.from(skeletons, (chip) => chip.textContent)).toEqual(["전체00", "시작 예정00", "종료 예정00"]);
});

it("shows an unknown start count after a first-load client error", () => {
  mockClientList([], { hasData: false, isError: true });
  render(<DashboardPage />);

  expectStartCount("-");
});

it("uses the cached start rows after a client refetch error", () => {
  mockClientList([startsToday], { isError: true });
  render(<DashboardPage />);

  expectStartCount("1");
  expect(screen.getByRole("button", { name: "시작 예정 1" })).toBeInTheDocument();
});

it("uses the start row in the all filter when one client starts and ends within the window", () => {
  mockClientList([{ ...startsToday, serviceStatus: "active", endDate: "2026-06-12" }]);
  render(<DashboardPage />);

  expect(filterChips().map((chip) => chip.textContent)).toEqual(["전체 1", "시작 예정 1", "종료 예정 1"]);
  expect(visibleRows()).toEqual([["시작오늘", "서비스 시작 오늘"]]);
  expectStartCount("1");
});

it("orders rows with the same date by client id", () => {
  mockClientList([
    client({ id: 14, name: "새종료", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-12" }),
    client({ id: 13, name: "옛종료", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-12" }),
    client({ id: 12, name: "새시작", serviceStatus: "waiting", startDate: "2026-06-11", endDate: "2026-07-10" }),
    client({ id: 11, name: "옛시작", serviceStatus: "waiting", startDate: "2026-06-11", endDate: "2026-07-10" }),
  ]);
  render(<DashboardPage />);

  expect(filterChips().map((chip) => chip.textContent)).toEqual(["전체 4", "시작 예정 2", "종료 예정 2"]);
  expect(visibleRows()).toEqual([
    ["옛시작", "서비스 시작 1 영업일 남음"],
    ["새시작", "서비스 시작 1 영업일 남음"],
    ["옛종료", "서비스 종료 2 영업일 남음"],
    ["새종료", "서비스 종료 2 영업일 남음"],
  ]);
});

it("applies Saturday service to the ending filter and its countdown", () => {
  jest.setSystemTime(new Date("2026-06-11T03:00:00Z"));
  const monday = client({
    id: 1, name: "월요일 종료", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-15",
  });
  const tuesday = { ...monday, id: 3, name: "화요일 종료", endDate: "2026-06-16" };
  mockClientList([
    { ...monday, id: 2, name: "월요일 종료 토요일 근무", allowSaturdayService: true },
    monday,
    { ...tuesday, id: 4, name: "화요일 종료 토요일 근무", allowSaturdayService: true },
    tuesday,
  ]);
  render(<DashboardPage />);

  fireEvent.click(screen.getByRole("button", { name: "종료 예정 3" }));
  expect(visibleRows()).toEqual([
    ["월요일 종료", "서비스 종료 2 영업일 남음"],
    ["월요일 종료 토요일 근무", "서비스 종료 3 영업일 남음"],
    ["화요일 종료", "서비스 종료 3 영업일 남음"],
  ]);
});
