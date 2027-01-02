import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";

import type { ClientDetailContent } from "@/components/app/clients/client-detail";
import type { ClientFormDialog } from "@/components/app/clients/ClientFormDialog";
import type { MobileDetailSheet } from "@/components/app/mobile-redesign/detail-sheet";
import { resetBackClosesLayerForTests, useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import type { DashboardDueData } from "@/hooks/useDashboardDue";

import DashboardPage from "../page";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), redirect: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "qa-user" }) }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useIssueContract", () => ({ useIssueContract: () => jest.fn() }));
jest.mock("@/hooks/useClientMessageHistory", () => ({ useClientMessageHistory: () => ({ notificationLogs: [] }) }));
jest.mock("@/hooks/useListInfiniteScroll", () => ({ useListInfiniteScroll: () => ({ visibleCount: 1 }) }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/hooks/useClients", () => ({ useDeleteClient: () => ({ isPending: mockDeletePending }) }));
jest.mock("@/hooks/useDashboardDue", () => ({ useDashboardDue: () => ({ data: mockDueData }) }));
jest.mock("@/hooks/use-back-closes-layer", () => {
  const actual = jest.requireActual("@/hooks/use-back-closes-layer");
  return { ...actual, useBackClosesLayer: jest.fn(actual.useBackClosesLayer) };
});
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  MobileDetailSheet: ({ isOpen, list, detail }: ComponentProps<typeof MobileDetailSheet>) => (
    <>{list}{isOpen && <section aria-label="고객 상세">{detail}</section>}</>
  ),
}));
jest.mock("@/components/app/clients/client-detail", () => ({
  ClientDetailContent: ({ client, onEdit, onDelete }: ComponentProps<typeof ClientDetailContent>) => (
    <>
      <button onClick={() => onEdit(client)}>고객 수정</button>
      <button onClick={() => onDelete(client.id)}>고객 삭제</button>
    </>
  ),
}));
jest.mock("@/components/app/clients/ClientFormDialog", () => ({
  ClientFormDialog: ({ open, client, onClose }: ComponentProps<typeof ClientFormDialog>) => (
    open && (
      <section aria-label="고객 수정 양식">
        {client?.name}<button onClick={onClose}>양식 닫기</button>
      </section>
    )
  ),
}));

const mockDueData: DashboardDueData = {
  asOf: "2026-06-10",
  stats: { activeClients: 0, contractsNotSent: 0, contractsPendingSignature: 0, upcomingThisMonth: 0, upcomingNextMonth: 0 },
  counts: { starting: 1, ending: 0, total: 1 },
  rows: [{
    id: 163, name: "QA 예정 고객", birthday: null, dueDate: null, birthDate: null, address: null, phone: null,
    primaryEmployee: null, secondaryEmployee: null, type: null, duration: null, fullPrice: null, grant: null,
    actualPrice: null, startDate: "2026-06-12", endDate: null, careCenter: false, voucherClient: false,
    breastPump: false, serviceStatus: "pre_booking", bookingConfirmedAt: null, eDocId: null,
    hasSigned: false, documentStatus: null, due: { group: "starting", date: "2026-06-12", businessDaysLeft: 2 },
  }],
};
let mockDeletePending = false;
const mockBack = jest.mocked(useBackClosesLayer);
const actualBack = jest.requireActual<typeof import("@/hooks/use-back-closes-layer")>("@/hooks/use-back-closes-layer");
const dashboardState = { kept: true };
const clientRow = () => screen.getByText("QA 예정 고객");
const detail = () => screen.queryByRole("region", { name: "고객 상세" });
const layer = (index: number) => mockBack.mock.calls.slice(-3)[index];

beforeEach(() => {
  resetBackClosesLayerForTests();
  window.history.replaceState(dashboardState, "", "/dashboard");
  jest.spyOn(window.history, "go").mockImplementation(() => undefined);
  mockBack.mockClear().mockImplementation(actualBack.useBackClosesLayer);
  mockDeletePending = false;
});

afterEach(() => {
  resetBackClosesLayerForTests();
  jest.restoreAllMocks();
});

it("closes the detail sheet on popstate and keeps the dashboard list", () => {
  render(<DashboardPage />);
  fireEvent.click(clientRow());
  expect(detail()).toBeInTheDocument();
  expect(window.history.state).toMatchObject(dashboardState);
  expect(window.history.state).not.toEqual(dashboardState);

  window.history.replaceState(dashboardState, "");
  act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state })));

  expect(detail()).not.toBeInTheDocument();
  expect(clientRow()).toBeVisible();
  expect(window.location.pathname).toBe("/dashboard");
  expect(window.history.go).not.toHaveBeenCalled();
});

describe("dashboard Back layer registration", () => {
  beforeEach(() => mockBack.mockImplementation(() => undefined));

  it("registers the detail and returns to the list", () => {
    render(<DashboardPage />);
    expect(layer(0)).toEqual([false, expect.any(Function)]);
    fireEvent.click(clientRow());
    expect(layer(0)).toEqual([true, expect.any(Function)]);

    act(() => layer(0)[1]());
    expect(layer(0)[0]).toBe(false);
    expect(detail()).not.toBeInTheDocument();
    expect(clientRow()).toBeVisible();
  });

  it("closes only the delete confirmation and disables Back while deletion is pending", () => {
    const { rerender } = render(<DashboardPage />);
    expect(layer(1)).toEqual([false, expect.any(Function), { closeDisabled: false }]);
    fireEvent.click(clientRow());
    fireEvent.click(screen.getByRole("button", { name: "고객 삭제" }));
    expect(layer(1)).toEqual([true, expect.any(Function), { closeDisabled: false }]);

    mockDeletePending = true;
    rerender(<DashboardPage />);
    expect(layer(1)).toEqual([true, expect.any(Function), { closeDisabled: true }]);
    expect(screen.getByRole("button", { name: "취소" })).toBeDisabled();

    mockDeletePending = false;
    rerender(<DashboardPage />);
    act(() => layer(1)[1]());
    expect(layer(1)[0]).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(detail()).toBeVisible();
  });

  it("closes only the edit form", () => {
    render(<DashboardPage />);
    expect(layer(2)).toEqual([false, expect.any(Function)]);
    fireEvent.click(clientRow());
    fireEvent.click(screen.getByRole("button", { name: "고객 수정" }));
    expect(layer(2)).toEqual([true, expect.any(Function)]);
    expect(screen.getByRole("region", { name: "고객 수정 양식" })).toBeVisible();

    act(() => layer(2)[1]());
    expect(layer(2)[0]).toBe(false);
    expect(screen.queryByRole("region", { name: "고객 수정 양식" })).not.toBeInTheDocument();
    expect(detail()).toBeVisible();
  });
});
