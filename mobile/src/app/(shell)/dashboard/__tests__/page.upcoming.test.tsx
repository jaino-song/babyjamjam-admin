import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

import DashboardPage from "../page";
import { useDashboardDue, type DashboardDueData } from "@/hooks/useDashboardDue";
import { useListInfiniteScroll } from "@/hooks/useListInfiniteScroll";

jest.mock("@/hooks/useIssueContract", () => ({ useIssueContract: () => jest.fn() }));

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), redirect: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "qa-user" }) }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useClients", () => ({
  clientQueryKeys: { detail: jest.fn(), lists: jest.fn() },
  useDeleteClient: () => ({}),
}));
jest.mock("@/hooks/useDashboardDue", () => ({ useDashboardDue: jest.fn() }));
jest.mock("@/hooks/useClientMessageHistory", () => ({ useClientMessageHistory: () => ({ notificationLogs: [] }) }));
jest.mock("@/hooks/useListInfiniteScroll", () => ({ useListInfiniteScroll: jest.fn() }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/components/app/clients/ClientFormDialog", () => ({ ClientFormDialog: () => null }));
jest.mock("@/components/app/clients/client-detail", () => ({ ClientDetailContent: () => null }));
jest.mock("@/components/app/ui/MobileTwoButtonModal", () => ({ MobileTwoButtonModal: () => null }));
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  MobileDetailSheet: ({ list }: { list: ReactNode }) => <>{list}</>,
}));

const dueQuery = jest.mocked(useDashboardDue);
const listScrollHook = jest.mocked(useListInfiniteScroll);

const plannedClient: DashboardDueData["rows"][number] = {
  id: 163,
  name: "QA 예정 고객",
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
  startDate: "2026-06-12T00:00:00+09:00",
  endDate: null,
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  serviceStatus: "pre_booking",
  bookingConfirmedAt: null,
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
  due: { group: "starting", date: "2026-06-12", businessDaysLeft: 2 },
};

const plannedClientOnPageTwo = {
  ...plannedClient,
  id: 164,
  name: "QA 2페이지 예정 고객",
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  listScrollHook.mockReturnValue({ visibleCount: 8, isInitialLoad: true, hasMore: false } as ReturnType<typeof useListInfiniteScroll>);
  mockDue([plannedClient, plannedClientOnPageTwo]);
});

afterEach(() => {
  jest.useRealTimers();
});

function mockDue(rows: DashboardDueData["rows"]) {
  dueQuery.mockReturnValue({
    data: {
      asOf: "2026-06-10",
      stats: {
        activeClients: 0,
        contractsNotSent: 0,
        contractsPendingSignature: 0,
        upcomingThisMonth: 0,
        upcomingNextMonth: 0,
      },
      counts: { starting: rows.length, ending: 0, total: rows.length },
      rows,
    },
    error: null,
    isLoading: false,
    isError: false,
    isPaused: false,
    isFetching: false,
    refetch: jest.fn(),
  });
}

it("shows a pre-booking client from a later page of the due query", () => {
  render(<DashboardPage />);

  const upcomingFilter = screen.getByRole("button", { name: /시작 예정/ });
  expect(upcomingFilter).toHaveTextContent("2");

  fireEvent.click(upcomingFilter);

  expect(screen.getByText("QA 예정 고객")).toBeInTheDocument();
  expect(screen.getByText("QA 2페이지 예정 고객")).toBeInTheDocument();
});

it("keeps all dashboard records reachable through the sentinel with the manual footer hidden", () => {
  const originalIntersection = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
  const originalResize = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  const observers: Array<{ notify: (isIntersecting: boolean) => void; observe: jest.Mock }> = [];
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: jest.fn().mockImplementation((callback: IntersectionObserverCallback) => {
      const observer = {
        notify: (isIntersecting: boolean) => callback(
          [{ isIntersecting } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        ),
        observe: jest.fn(),
        disconnect: jest.fn(),
      };
      observers.push(observer);
      return observer;
    }),
  });
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: jest.fn().mockImplementation(() => ({ observe: jest.fn(), disconnect: jest.fn() })),
  });
  jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(250);
  jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
  listScrollHook.mockImplementation(jest.requireActual("@/hooks/useListInfiniteScroll").useListInfiniteScroll);
  const clients = Array.from({ length: 15 }, (_, index) => ({
    ...plannedClient,
    id: 200 + index,
    name: `자동 스크롤 고객 ${index + 1}`,
  }));
  mockDue(clients);

  try {
    const { container } = render(<DashboardPage />);
    const sentinelSelector = '[data-component="mobile_dashboard_page_content_list-card_body_load-sentinel"]';
    expect(container.querySelector('[data-component="mobile_dashboard_page_content_list-card_load-more"]')).not.toBeInTheDocument();
    expect(screen.getByText("자동 스크롤 고객 1")).toBeInTheDocument();
    expect(screen.queryByText("자동 스크롤 고객 15")).not.toBeInTheDocument();
    expect(container.querySelectorAll(".list-item")).toHaveLength(3);
    expect(container.querySelector(sentinelSelector)).toBeInTheDocument();
    expect(observers[0]?.observe).toHaveBeenCalledWith(container.querySelector(sentinelSelector));

    act(() => observers[observers.length - 1].notify(false));
    expect(container.querySelectorAll(".list-item")).toHaveLength(3);
    act(() => observers[observers.length - 1].notify(true));
    expect(container.querySelectorAll(".list-item")).toHaveLength(9);
    act(() => observers[observers.length - 1].notify(true));

    for (const client of clients) expect(screen.getByText(client.name)).toBeInTheDocument();
    expect(container.querySelectorAll(".list-item")).toHaveLength(15);
    expect(container.querySelector(sentinelSelector)).not.toBeInTheDocument();
  } finally {
    cleanup();
    jest.restoreAllMocks();
    for (const [name, descriptor] of [
      ["IntersectionObserver", originalIntersection],
      ["ResizeObserver", originalResize],
    ] as const) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
