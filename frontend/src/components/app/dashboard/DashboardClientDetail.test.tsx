import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { DashboardClientDetail } from "./DashboardClientDetail";

const mockPanelProps = jest.fn();
jest.mock("@/components/app/clients/ClientDetailPanel", () => ({
  ClientDetailPanel: (props: { trailing: ReactNode; onCreateContract?: () => void }) => {
    mockPanelProps(props);
    return (
      <div data-testid="panel">
        {props.trailing}
        {props.onCreateContract ? <button type="button" onClick={props.onCreateContract}>계약서 만들기</button> : null}
      </div>
    );
  },
}));
jest.mock("@/components/app/clients/ClientFormDialog", () => ({
  ClientFormDialog: ({ open, client, onClose }: { open: boolean; client: Client | null; onClose: () => void }) => open
    ? <div data-testid="edit-form" data-client={client?.name}><button type="button" onClick={onClose}>수정 창 닫기</button></div>
    : null,
}));
jest.mock("@/components/app/clients/MaternityContractDialog", () => ({
  MaternityContractDialog: ({ client, "data-component": name }: { client: Client; "data-component": string }) => (
    <div data-testid="contract-dialog" data-component={name}>{client.name}</div>
  ),
}));
jest.mock("@/components/app/service-record/ServiceRecordScheduleDialog", () => ({
  ServiceRecordScheduleDialog: ({ clientId }: { clientId: number }) => <div data-testid="schedule-dialog" data-client-id={clientId} />,
}));
jest.mock("@/components/app/clients/ServiceRecordLinkResetResultModal", () => ({
  ServiceRecordLinkResetResultModal: () => null,
  ServiceRecordLinkResetScope: () => null,
}));

const mockRefetch = jest.fn();
const mockDelete = jest.fn();
let mockFreshClient: Client | undefined;
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useClient: () => ({ data: mockFreshClient, refetch: mockRefetch }),
  useDeleteClient: () => ({ mutateAsync: mockDelete, isPending: false }),
}));
const mockOpenReceipt = jest.fn();
const mockUseSendClientReceipt = jest.fn((...scope: unknown[]) => ({ open: mockOpenReceipt, dialog: null, scope }));
jest.mock("@/features/clients/hooks/use-send-client-receipt", () => ({
  useSendClientReceipt: (...scope: unknown[]) => mockUseSendClientReceipt(...scope),
}));
jest.mock("@/features/service-records/hooks/use-service-records", () => ({
  useResetServiceRecordHousehold: () => ({ reset: jest.fn(), review: { loading: false, scope: null }, discard: jest.fn() }),
}));
jest.mock("@/features/system-templates/branch-context", () => ({ useActiveBranchId: () => "branch-a" }));
let mockAuthUser = { role: "owner", branchRole: null as string | null };
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({ data: mockAuthUser, isPending: false, isLoading: false, isFetching: false, isError: false }),
}));
const mockToast = jest.fn();
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));
const mockInvalidate = jest.fn();
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: mockInvalidate }) }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));

const client: Client = {
  id: 7, name: "QA-대시보드 고객", birthday: null, dueDate: null, birthDate: null,
  address: null, phone: null, primaryEmployee: null, secondaryEmployee: null,
  type: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
  startDate: null, endDate: null, careCenter: null, voucherClient: false,
  breastPump: false, serviceStatus: "waiting", eDocId: null, hasSigned: false,
  bookingConfirmedAt: "2026-10-13T00:00:00.000Z", documentStatus: null,
};
const MENU = { name: "고객 작업 메뉴 열기" };
const onDeleted = jest.fn();
const detail = (shown: Client | null = client) => (
  <DashboardClientDetail
    client={shown}
    unresolved={shown ? undefined : { state: "pending", clientId: 7, onRetry: jest.fn(), isRetrying: false }}
    onBookingConfirmed={jest.fn()}
    onDeleted={onDeleted}
  />
);
const openMenu = () => fireEvent.keyDown(screen.getByRole("button", MENU), { key: "ArrowDown" });
const choose = async (name: string) => fireEvent.click(await screen.findByRole("menuitem", { name }));

beforeEach(() => {
  jest.clearAllMocks();
  mockFreshClient = undefined;
  mockAuthUser = { role: "owner", branchRole: null };
});

it("shows the client page's panel layout, not a dashboard-only one", () => {
  render(detail());
  const props = mockPanelProps.mock.calls.at(-1)![0];
  expect(props).not.toHaveProperty("stableGeometry");
  expect(props.dataComponentPrefix).toBe("desktop_dashboard_client-detail_panel");
});

it("offers the client page's actions, plus a link to that page", async () => {
  render(detail());
  const trigger = screen.getByRole("button", MENU);
  expect(trigger).toHaveAttribute("data-size", "icon");
  expect(trigger).toHaveAttribute("data-component", "desktop_dashboard_client-detail_panel_header_menu");
  openMenu();

  expect(await screen.findByRole("menuitem", { name: "고객 페이지에서 보기" })).toHaveAttribute("href", "/clients?id=7");
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "고객 페이지에서 보기",
    "수정",
    "서비스 계약서 생성",
    "본인부담금 영수증 발송",
    "제공기록지 보기",
    "제공기록지 일정 변경",
    "제공기록지 링크 재설정",
    "삭제",
  ]);
});

it("keeps the branch-management items away from a user who cannot manage the branch", async () => {
  mockAuthUser = { role: "staff", branchRole: "employee" };
  render(detail());
  openMenu();

  await screen.findByRole("menuitem", { name: "수정" });
  expect(screen.queryByRole("menuitem", { name: "제공기록지 보기" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "제공기록지 일정 변경" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "제공기록지 링크 재설정" })).not.toBeInTheDocument();
});

it("keeps one inert menu slot while the client is unknown, and the same slot once it is known", () => {
  const { rerender } = render(detail(null));
  expect(screen.queryByRole("button", MENU)).not.toBeInTheDocument();
  const slot = document.querySelector<HTMLElement>('[data-component="desktop_dashboard_client-detail_panel_header_menu"]')!;
  expect(slot).toBeDisabled();
  expect(slot).toHaveAttribute("aria-hidden", "true");
  expect(slot).toHaveAttribute("tabindex", "-1");
  expect(slot).toHaveClass("invisible");
  fireEvent.keyDown(slot, { key: "ArrowDown" });
  expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
  expect(mockUseSendClientReceipt).toHaveBeenLastCalledWith("branch-a", null, undefined);

  rerender(detail());
  expect(screen.getByRole("button", MENU)).toBe(slot);
  expect(slot).toBeEnabled();
  expect(slot).not.toHaveClass("invisible");
});

it("opens the edit form with a fresh read of the client", async () => {
  mockRefetch.mockResolvedValue({ isSuccess: true, data: { ...client, name: "QA-새로 읽은 고객" } });
  render(detail());
  openMenu();
  await choose("수정");

  expect(await screen.findByTestId("edit-form")).toHaveAttribute("data-client", "QA-새로 읽은 고객");
  fireEvent.click(screen.getByRole("button", { name: "수정 창 닫기" }));
  expect(screen.queryByTestId("edit-form")).not.toBeInTheDocument();
});

it("reports a failed read instead of opening the edit form", async () => {
  mockRefetch.mockResolvedValue({ isSuccess: false, data: undefined });
  render(detail());
  openMenu();
  await choose("수정");

  await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
    variant: "destructive",
    description: "고객 정보를 불러오지 못했어요. 다시 시도해 주세요.",
  }));
  expect(screen.queryByTestId("edit-form")).not.toBeInTheDocument();
});

it("does not open the edit form for a client that is no longer shown", async () => {
  let answer: (value: unknown) => void = () => undefined;
  mockRefetch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const { rerender } = render(detail());
  openMenu();
  await choose("수정");

  rerender(detail({ ...client, id: 8, name: "QA-다른 고객" }));
  await act(async () => { answer({ isSuccess: true, data: client }); });
  expect(screen.queryByTestId("edit-form")).not.toBeInTheDocument();
  expect(mockToast).not.toHaveBeenCalled();
});

it("opens the contract dialog from the empty contracts tab, named after the dashboard", () => {
  render(detail());
  fireEvent.click(screen.getByRole("button", { name: "계약서 만들기" }));
  expect(screen.getByTestId("contract-dialog")).toHaveAttribute("data-component", "desktop_dashboard_client-detail_maternity-contract-dialog");
  expect(screen.getByTestId("contract-dialog")).toHaveTextContent("QA-대시보드 고객");
});

it("hides the contract action while the client already has an active contract", async () => {
  render(detail({ ...client, eDocId: "doc-1", documentStatus: "requested" }));
  expect(screen.queryByRole("button", { name: "계약서 만들기" })).not.toBeInTheDocument();
  openMenu();
  await screen.findByRole("menuitem", { name: "수정" });
  expect(screen.queryByRole("menuitem", { name: "서비스 계약서 생성" })).not.toBeInTheDocument();
});

it("passes the receipt the shown client and its saved received date", async () => {
  mockFreshClient = { ...client, copaymentReceivedDate: "2026-10-01" } as Client;
  render(detail());
  expect(mockUseSendClientReceipt).toHaveBeenLastCalledWith("branch-a", 7, "2026-10-01");
  openMenu();
  await choose("본인부담금 영수증 발송");
  expect(mockOpenReceipt).toHaveBeenCalledTimes(1);
});

it("deletes after approval and tells the dashboard which client went away", async () => {
  mockDelete.mockResolvedValue(undefined);
  render(detail());
  openMenu();
  await choose("삭제");
  expect(mockDelete).not.toHaveBeenCalled();

  const approval = await screen.findByRole("dialog");
  fireEvent.click(within(approval).getByRole("button", { name: "삭제" }));
  await waitFor(() => expect(mockDelete).toHaveBeenCalledWith(7));
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(7));
});
