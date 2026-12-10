import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

import DashboardPage from "../page";
import { compactDashboardBadges } from "../dashboard-badges";
import { ClientDetailContent } from "@/components/app/clients/client-detail";
import { DashboardRedesign } from "@/components/app/mobile-redesign/DashboardRedesign";
import { useDashboardDue, type DashboardDueData } from "@/hooks/useDashboardDue";

const mockQueryClient = {
  setQueryData: jest.fn(),
  setQueriesData: jest.fn(),
  invalidateQueries: jest.fn(),
};

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), redirect: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => mockQueryClient }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "qa-user" }) }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useIssueContract", () => ({ useIssueContract: () => jest.fn() }));
jest.mock("@/hooks/useClients", () => ({
  clientQueryKeys: { detail: (id: number) => ["clients", "detail", id], lists: () => ["clients", "list"] },
  useDeleteClient: () => ({}),
}));
jest.mock("@/hooks/useDashboardDue", () => ({
  ...jest.requireActual("@/hooks/useDashboardDue"),
  useDashboardDue: jest.fn(),
}));
jest.mock("@/hooks/useClientMessageHistory", () => ({ useClientMessageHistory: () => ({ notificationLogs: [] }) }));
jest.mock("@/hooks/useListInfiniteScroll", () => ({
  useListInfiniteScroll: () => ({ visibleCount: 8, hasMore: false }),
}));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/components/app/clients/ClientFormDialog", () => ({ ClientFormDialog: () => null }));
jest.mock("@/components/app/clients/client-detail", () => ({ ClientDetailContent: jest.fn(() => null) }));
jest.mock("@/components/app/ui/MobileTwoButtonModal", () => ({ MobileTwoButtonModal: () => null }));
jest.mock("@/components/app/mobile-redesign/DashboardRedesign", () => {
  const actual = jest.requireActual<typeof import("@/components/app/mobile-redesign/DashboardRedesign")>("@/components/app/mobile-redesign/DashboardRedesign");
  return { DashboardRedesign: jest.fn(actual.DashboardRedesign) };
});
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  MobileDetailSheet: ({ list, detail }: { list: ReactNode; detail: ReactNode }) => <>{list}{detail}</>,
}));
jest.mock("../dashboard-badges", () => {
  const actual = jest.requireActual<typeof import("../dashboard-badges")>("../dashboard-badges");
  return { compactDashboardBadges: jest.fn(actual.compactDashboardBadges) };
});

const dueQuery = jest.mocked(useDashboardDue);
const stats = {
  activeClients: 31,
  contractsPendingSignature: 2,
  contractsNotSent: 4,
  upcomingThisMonth: 40,
  upcomingNextMonth: 0,
};

const rows = [
  { id: 1, name: "고객 1", serviceStatus: "waiting", due: { group: "starting", date: "2026-06-12", businessDaysLeft: 2 } },
  { id: 3, name: "고객 3", serviceStatus: "pre_booking", due: { group: "starting", date: "2026-06-10", businessDaysLeft: 0 } },
  { id: 7, name: "고객 7", serviceStatus: "waiting", due: { group: "ending", date: "2026-06-11", businessDaysLeft: 1 } },
] as DashboardDueData["rows"];

function mockDue(overrides: Partial<DashboardDueData> = {}) {
  dueQuery.mockReturnValue({
    data: {
      asOf: "2026-06-10",
      counts: { starting: 2, ending: 1, total: 3 },
      stats,
      rows,
      ...overrides,
    },
    error: null,
    isLoading: false,
    isError: false,
    isFetching: false,
    isPaused: false,
    refetch: jest.fn(),
  });
}

function visibleRows() {
  return Array.from(document.querySelectorAll(".list-item"), (row) => [
    row.querySelector(".list-name")?.textContent,
    row.querySelector(".dday")?.textContent,
    row.querySelector(".dday")?.classList.contains("urgent"),
  ]);
}

function tileValue(label: string) {
  return screen.getByText(label).closest('[data-slot="stat-mini"]')?.querySelector('[data-slot="stat-mini-value"]');
}

it("uses the server row order, due labels and group for each filter", () => {
  mockDue();
  render(<DashboardPage />);

  expect(screen.getByRole("button", { name: "전체 3" })).toBeInTheDocument();
  expect(screen.queryByText("조치 필요")).not.toBeInTheDocument();
  expect(screen.queryByText("7일 내 시작 예정")).not.toBeInTheDocument();
  const expectedRows = [
    ["고객 1", "서비스 시작 2 영업일 남음", true],
    ["고객 3", "서비스 시작 오늘", true],
    ["고객 7", "서비스 종료 1 영업일 남음", true],
  ];
  expect(visibleRows()).toEqual(expectedRows);

  fireEvent.click(screen.getByRole("button", { name: "시작 예정 2" }));
  expect(visibleRows()).toEqual(expectedRows.slice(0, 2));

  fireEvent.click(screen.getByRole("button", { name: "종료 예정 1" }));
  expect(visibleRows()).toEqual(expectedRows.slice(2));
});

it("compacts badges for 전체 and keeps all badges for 시작 예정", () => {
  const compact = jest.mocked(compactDashboardBadges);
  mockDue({
    counts: { starting: 1, ending: 0, total: 1 },
    rows: [{
      ...rows[0],
      badges: [
        { key: "contract_required", status: "terminated" },
        { key: "service_status", status: "pending" },
        { key: "breast_pump", status: "breastPump" },
      ],
    }],
  });
  render(<DashboardPage />);
  const badges = () => screen.getByText("고객 1").closest(".list-item")?.querySelector(".list-row-badges");
  expect(badges()).toHaveTextContent(/^계약서 필요\+1$/);

  compact.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "시작 예정 1" }));
  expect(badges()).toHaveTextContent(/^계약서 필요\+2$/);
  // Grouped rows already hold the originals, so unused compaction would be invisible here.
  expect(compact).not.toHaveBeenCalled();
});

it("sets periodMismatch only for true server flags in both compacted and grouped rows", () => {
  mockDue({
    counts: { starting: 3, ending: 0, total: 3 },
    rows: [
      { ...rows[0], servicePeriodMismatch: true },
      { ...rows[1], servicePeriodMismatch: false },
      { ...rows[2], due: rows[0].due },
    ],
  });
  render(<DashboardPage />);

  for (const filter of ["전체 3", "시작 예정 3"]) {
    fireEvent.click(screen.getByRole("button", { name: filter }));
    const mappedRows = jest.mocked(DashboardRedesign).mock.lastCall?.[0].sections[0]?.rows ?? [];
    expect(mappedRows.map((row) => row.id)).toEqual([1, 3, 7]);
    expect(mappedRows[0]).toHaveProperty("periodMismatch", true);
    expect(mappedRows[1]).not.toHaveProperty("periodMismatch");
    expect(mappedRows[2]).not.toHaveProperty("periodMismatch");
  }
});

it("invalidates the dashboard due list after a detail sheet client update", () => {
  mockDue();
  const detail = jest.mocked(ClientDetailContent);
  detail.mockClear();
  mockQueryClient.invalidateQueries.mockClear();
  render(<DashboardPage />);

  fireEvent.click(screen.getByText("고객 1"));
  const props = detail.mock.lastCall?.[0];
  expect(props?.client.id).toBe(1);
  act(() => props?.onClientUpdated({ ...rows[0], name: "편집된 고객" }));

  expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
});

it("shows the Saturday date when a future start has zero business days left", () => {
  mockDue({
    asOf: "2026-06-12",
    counts: { starting: 1, ending: 0, total: 1 },
    rows: [{ ...rows[0], due: { group: "starting", date: "2026-06-13", businessDaysLeft: 0 } }],
  });
  render(<DashboardPage />);

  expect(screen.getByText("서비스 시작 6/13(토)")).toBeInTheDocument();
});

it("uses counts from the server for the chips and the start tile", () => {
  mockDue({ counts: { starting: 7, ending: 5, total: 12 } });
  render(<DashboardPage />);

  for (const name of ["전체 12", "시작 예정 7", "종료 예정 5"]) {
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
  }
  expect(tileValue("3일 내 시작 예정")).toHaveTextContent(/^7$/);
});

it("uses tiles from the server and marks both contract counts urgent", () => {
  mockDue({ counts: { starting: 7, ending: 5, total: 12 } });
  render(<DashboardPage />);

  expect(tileValue("서비스 진행 중")).toHaveTextContent(/^31$/);
  expect(tileValue("3일 내 시작 예정")).toHaveTextContent(/^7$/);
  expect(tileValue("검토 필요 문서")).toHaveTextContent(/^2$/);
  expect(tileValue("계약서 발송 필요")).toHaveTextContent(/^4$/);
  expect(tileValue("검토 필요 문서")).toHaveClass("urgent");
  expect(tileValue("계약서 발송 필요")).toHaveClass("urgent");
});

it("refreshes the displayed rows, filter counts and start tile when the due result changes days", () => {
  mockDue();
  const { rerender } = render(<DashboardPage />);

  mockDue({
    asOf: "2026-06-11",
    counts: { starting: 1, ending: 0, total: 1 },
    rows: [{ ...rows[0], due: { ...rows[0].due, businessDaysLeft: 1 } }],
  });
  rerender(<DashboardPage />);

  expect(visibleRows()).toEqual([["고객 1", "서비스 시작 1 영업일 남음", true]]);
  for (const name of ["전체 1", "시작 예정 1", "종료 예정 0"]) {
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
  }
  expect(tileValue("3일 내 시작 예정")).toHaveTextContent(/^1$/);
});
