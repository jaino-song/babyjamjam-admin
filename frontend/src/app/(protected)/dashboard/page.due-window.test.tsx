import { act, render, screen, within } from "@testing-library/react";

import {
  fetchDashboardClientPage,
  useDashboardOverview,
  type DashboardOverview,
} from "@/hooks/useDashboardStats";
import type { Client } from "@/lib/client/types";
import DashboardPage from "./page";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
  redirect: jest.fn(),
}));
jest.mock("@/hooks/useDashboardStats", () => ({
  fetchDashboardClientPage: jest.fn(),
  useDashboardOverview: jest.fn(),
}));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "test" }) }));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/components/app/clients/ClientDetailPanel", () => ({
  ClientDetailPanel: () => null,
}));

function makeClient(
  overrides: Pick<Client, "id" | "name" | "serviceStatus" | "startDate" | "endDate"> &
    Partial<Pick<Client, "actionRequired" | "allowSaturdayService">>,
): Client {
  return {
    birthday: null, dueDate: null, birthDate: null, address: null, phone: null,
    primaryEmployee: null, secondaryEmployee: null, type: null, duration: null,
    fullPrice: null, grant: null, actualPrice: null, careCenter: null, voucherClient: false,
    breastPump: false, eDocId: null, hasSigned: false, bookingConfirmedAt: null,
    documentStatus: null,
    ...overrides,
  };
}

const endingTomorrow = makeClient({
  id: 7, name: "종료내일", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-11",
});
const startingOutsideWindow = makeClient({
  id: 2, name: "시작나흘", serviceStatus: "waiting", startDate: "2026-06-16", endDate: "2026-07-10",
});
const endingOutsideWindow = makeClient({
  id: 4, name: "종료나흘", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-16",
});

function clientPage(data: Client[], page = 1, totalPages = 1): DashboardOverview["clients"] {
  return { data, page, totalPages, total: totalPages === 1 ? data.length : 101, limit: 50 };
}

function mockOverview(clients: DashboardOverview["clients"]) {
  const data: DashboardOverview = {
    stats: { activeClients: 0, contractsNotSent: 0, contractsPendingSignature: 0, upcomingThisMonth: 0, upcomingNextMonth: 0 },
    clients,
  };
  jest.mocked(useDashboardOverview).mockReturnValue({
    data, isLoading: false, isError: false, isFetching: false, refetch: jest.fn(),
  } as unknown as ReturnType<typeof useDashboardOverview>);
}

const PANEL = "desktop_dashboard_split_activities-panel_list-panel";
const ROW = `[data-component="${PANEL}_list_item"]`;

function activityPanel(container: HTMLElement) {
  return within(container.querySelector<HTMLElement>(`[data-component="${PANEL}"]`)!);
}

function rowNames(container: HTMLElement) {
  return Array.from(container.querySelectorAll(`${ROW} [data-component="${PANEL}_list_item_content-title"]`), (node) => node.textContent);
}

function startTileValue() {
  return screen.getByText("3일 내 시작 예정", { exact: true })
    .closest('[data-slot="stat-mini-content"]')?.querySelector('[data-slot="stat-mini-value"]');
}

const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-06-10T03:00:00Z") });
  jest.mocked(fetchDashboardClientPage).mockReset();
});

afterEach(() => {
  jest.useRealTimers();
  if (originalObserver) {
    Object.defineProperty(globalThis, "IntersectionObserver", originalObserver);
  } else {
    Reflect.deleteProperty(globalThis, "IntersectionObserver");
  }
});

describe("DashboardPage due window", () => {
  it("shows starts before ends and counts the same starts in the tile", () => {
    mockOverview(clientPage([
      makeClient({ id: 1, name: "시작삼일", serviceStatus: "waiting", startDate: "2026-06-15", endDate: "2026-07-10" }),
      startingOutsideWindow,
      makeClient({ id: 3, name: "종료오늘", serviceStatus: "active", startDate: "2026-05-20", endDate: "2026-06-10" }),
      endingOutsideWindow,
      makeClient({
        id: 5, name: "조치필요", serviceStatus: "active", startDate: "2026-05-01", endDate: "2026-07-30",
        actionRequired: { reason: "발송 필요", priority: 3 },
      }),
      makeClient({ id: 6, name: "시작오늘", serviceStatus: "waiting", startDate: "2026-06-10", endDate: "2026-07-10" }),
      endingTomorrow,
      makeClient({ id: 8, name: "완료", serviceStatus: "completed", startDate: "2026-06-11", endDate: "2026-06-11" }),
    ]));

    const { container } = render(<DashboardPage />);
    expect(container.querySelectorAll(ROW)).toHaveLength(4);
    expect(rowNames(container)).toEqual(["시작오늘", "시작삼일", "종료오늘", "종료내일"]);
    expect(Array.from(container.querySelectorAll(`${ROW} [data-component="${PANEL}_list_item_content-subtitle"]`), (node) => node.textContent)).toEqual([
      "서비스 시작 오늘",
      "서비스 시작 3 영업일 남음",
      "서비스 종료 오늘",
      "서비스 종료 1 영업일 남음",
    ]);
    for (const name of ["시작나흘", "종료나흘", "조치필요", "완료"]) {
      expect(activityPanel(container).queryByText(name, { exact: true })).not.toBeInTheDocument();
    }
    expect(startTileValue()).toHaveTextContent(/^2$/);
    expect(screen.queryByText("곧 시작 예정")).not.toBeInTheDocument();
  });

  it("refreshes the due rows and start tile at Korea midnight", () => {
    jest.setSystemTime(new Date("2026-06-10T14:59:00Z"));
    mockOverview(clientPage([
      makeClient({ id: 1, name: "오늘시작", serviceStatus: "waiting", startDate: "2026-06-10", endDate: "2026-07-10" }),
      makeClient({ id: 2, name: "내일시작", serviceStatus: "waiting", startDate: "2026-06-11", endDate: "2026-07-10" }),
    ]));

    const { container } = render(<DashboardPage />);
    const rows = container.querySelectorAll<HTMLElement>(ROW);
    expect(rows).toHaveLength(2);
    expect(rowNames(container)).toEqual(["오늘시작", "내일시작"]);
    expect(within(rows[0]).getByText("서비스 시작 오늘")).toBeVisible();
    expect(within(rows[1]).getByText("서비스 시작 1 영업일 남음")).toBeVisible();
    expect(startTileValue()).toHaveTextContent(/^2$/);

    act(() => {
      jest.advanceTimersByTime(2 * 60 * 1000);
    });

    expect(rowNames(container)).toEqual(["내일시작"]);
    expect(container.querySelectorAll(ROW)).toHaveLength(1);
    expect(activityPanel(container).queryByText("오늘시작", { exact: true })).not.toBeInTheDocument();
    expect(activityPanel(container).getByText("서비스 시작 오늘")).toBeVisible();
    expect(startTileValue()).toHaveTextContent(/^1$/);
  });

  it("renders the empty message when no clients qualify", () => {
    mockOverview(clientPage([startingOutsideWindow, endingOutsideWindow]));

    const { container } = render(<DashboardPage />);
    expect(activityPanel(container).getByText("3영업일 내 시작·종료 예정인 고객이 없습니다")).toBeVisible();
  });

  it("shows a client matching both groups only as a start row", () => {
    mockOverview(clientPage([
      makeClient({ id: 9, name: "시작과종료", serviceStatus: "active", startDate: "2026-06-10", endDate: "2026-06-12" }),
    ]));

    const { container } = render(<DashboardPage />);
    expect(container.querySelectorAll(ROW)).toHaveLength(1);
    expect(rowNames(container)).toEqual(["시작과종료"]);
    expect(activityPanel(container).getByText("서비스 시작 오늘")).toBeVisible();
    expect(startTileValue()).toHaveTextContent(/^1$/);
  });

  it("uses ascending client ids for equal dates and service days for the end label", () => {
    mockOverview(clientPage([
      makeClient({
        id: 12, name: "기본 토요일 종료", serviceStatus: "active", startDate: null, endDate: "2026-06-13",
      }),
      makeClient({
        id: 11, name: "토요일 근무 종료", serviceStatus: "active", startDate: null, endDate: "2026-06-13",
        allowSaturdayService: true,
      }),
      makeClient({
        id: 13, name: "금요일 종료", serviceStatus: "active", startDate: null, endDate: "2026-06-12",
      }),
    ]));

    const { container } = render(<DashboardPage />);
    const rows = container.querySelectorAll<HTMLElement>(ROW);
    expect(rowNames(container)).toEqual(["금요일 종료", "토요일 근무 종료", "기본 토요일 종료"]);
    expect(within(rows[1]).getByText("서비스 종료 3 영업일 남음")).toBeVisible();
    expect(within(rows[2]).getByText("서비스 종료 2 영업일 남음")).toBeVisible();
  });

  it("loads every page while the sentinel is visible even when earlier pages have no matches", async () => {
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
    mockOverview(clientPage([startingOutsideWindow], 1, 3));
    const fetchNext = jest.mocked(fetchDashboardClientPage);
    fetchNext
      .mockResolvedValueOnce(clientPage([endingOutsideWindow], 2, 3))
      .mockResolvedValueOnce(clientPage([endingTomorrow], 3, 3));

    const { container } = render(<DashboardPage />);
    expect(await activityPanel(container).findByText("종료내일")).toBeVisible();
    expect(fetchNext.mock.calls).toEqual([[2, 50], [3, 50]]);
  });
});
