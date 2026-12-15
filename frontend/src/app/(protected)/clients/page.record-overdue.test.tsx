import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { Client } from "@/lib/client/types";
import ClientsPage from "./page";

let mockClients: Client[];
let queryClient: QueryClient;
const mockSearchParams = new URLSearchParams();
const mockRouter = { replace: jest.fn() };

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({}) }));
jest.mock("@/features/system-templates/branch-context", () => ({
  useActiveBranchId: () => "b1",
}));
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useClientDirectory: () => ({ clients: mockClients, isBranchContextReady: true }),
  useClientListSummary: () => ({}),
  useDeleteClient: () => ({}),
  useClient: () => ({ isBranchContextReady: true }),
}));
jest.mock("@/features/clients/hooks/use-send-client-receipt", () => ({
  useSendClientReceipt: () => ({}),
}));
jest.mock("@/components/app/clients/ServiceRecordMissingStatMini", () => ({
  ServiceRecordMissingStatMini: () => null,
}));
jest.mock("@/components/app/clients/ClientDetailPanel", () => ({
  ClientDetailPanel: () => null,
}));

const client: Client = {
  id: 1, name: "고객 김하늘", phone: null, address: "서울 강남구",
  birthday: null, dueDate: null, birthDate: null, primaryEmployee: null, secondaryEmployee: null,
  type: null, duration: null, fullPrice: null, grant: null, actualPrice: null, careCenter: null,
  voucherClient: false, breastPump: true, serviceStatus: "active", bookingConfirmedAt: null,
  eDocId: null, hasSigned: false, documentStatus: null, startDate: null, endDate: null,
  badges: [
    { key: "service_status", label: "진행중", status: "active", tone: "primary", priority: 1 },
    { key: "breast_pump", label: "유축기", status: "breastPump", tone: "neutral", priority: 2 },
  ],
};
const overdueLabel = "제공기록지가 완료되지 않았습니다";
const mismatchLabel = "계약서와 정보가 달라요";
const clientWithMismatch: Client = {
  ...client,
  badges: [
    ...(client.badges ?? []),
    { key: "contract_info_mismatch", status: "review", label: "정보 불일치", tone: "warning", priority: 5 },
  ],
};
const statusPath = "desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_content_item_status";

afterEach(() => queryClient.clear());

function renderPage(row: Client) {
  mockClients = [row];
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const page = () => <QueryClientProvider client={queryClient}><ClientsPage /></QueryClientProvider>;
  const { rerender } = render(page());
  return (nextRow: Client) => {
    mockClients = [nextRow];
    rerender(page());
  };
}

function clientRow() {
  return screen.getByRole("button", { name: /고객 김하늘/ });
}

it("shows only the overdue triangle when the contract info also mismatches and still selects the row", () => {
  renderPage({ ...clientWithMismatch, serviceRecordOverdue: true });

  const row = clientRow();
  const symbol = within(row).getByRole("img", { name: overdueLabel });
  expect(symbol).toHaveAttribute("data-component", `${statusPath}_record-overdue-warning`);
  expect(symbol).toHaveAttribute("data-slot", "warning-triangle-icon");
  expect(symbol).toHaveAttribute("title", overdueLabel);
  expect(symbol).toHaveTextContent(/^$/);
  expect(symbol.parentElement).toHaveAttribute("data-component", statusPath);
  expect(symbol.parentElement?.children).toHaveLength(1);
  expect(within(row).queryByRole("img", { name: mismatchLabel })).not.toBeInTheDocument();
  expect(row.querySelector('[data-slot="status-badge"]')).not.toBeInTheDocument();
  expect(within(row).queryByText(/^\+\d+$/)).not.toBeInTheDocument();

  expect(row).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(symbol);
  expect(row).toHaveAttribute("aria-pressed", "true");
});

it("shows the ClientListStatus mismatch icon and badge overflow when only the contract info mismatches", () => {
  renderPage(clientWithMismatch);

  const row = within(clientRow());
  const icon = row.getByRole("img", { name: mismatchLabel });
  const status = icon.closest('[data-source-component="ClientListStatus"]');
  expect(status).toHaveAttribute("data-component", `${statusPath}_badges`);
  expect(status).toContainElement(row.getByText("+2"));
  expect(row.queryByRole("img", { name: overdueLabel })).not.toBeInTheDocument();
});

it("shows only the period-mismatch warning when all three signals apply", () => {
  renderPage({ ...clientWithMismatch, servicePeriodMismatch: true, serviceRecordOverdue: true });

  const row = within(clientRow());
  expect(row.getByRole("img", { name: "서비스 기간 밖에 기록된 회차가 있어요" })).toBeInTheDocument();
  expect(row.queryByRole("img", { name: overdueLabel })).not.toBeInTheDocument();
  expect(row.queryByRole("img", { name: mismatchLabel })).not.toBeInTheDocument();
});

it("keeps the same badge and overflow markup when the overdue flag is false or absent", () => {
  const setRow = renderPage({ ...client, serviceRecordOverdue: false });

  function expectExistingStatus() {
    const row = clientRow();
    expect(within(row).getByText("진행중")).toHaveAttribute("data-slot", "status-badge");
    expect(within(row).getByText("+1")).toHaveAttribute("data-component", `${statusPath}_badges_more`);
    expect(within(row).queryByRole("img", { name: overdueLabel })).not.toBeInTheDocument();
    return row.outerHTML;
  }

  const falseMarkup = expectExistingStatus();
  setRow(client);
  expect(expectExistingStatus()).toBe(falseMarkup);
});
