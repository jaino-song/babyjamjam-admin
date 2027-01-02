import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { Client } from "@/lib/client/types";
import ClientsPage from "./page";

let mockClients: Client[];
const mockSearchParams = new URLSearchParams();
const mockRouter = { replace: jest.fn() };

jest.mock("next/navigation", () => ({
  usePathname: () => "/clients",
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({}) }));
jest.mock("@/features/system-templates/branch-context", () => ({
  useActiveBranchId: () => "b1",
}));
jest.mock("@/components/app/clients/UnlinkedDocuments", () => ({
  UnlinkedDocumentsCard: () => null,
  UnlinkedDocumentsPanel: () => null,
}));
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useClientDirectory: () => ({ clients: mockClients, isBranchContextReady: true }),
  useClientDocumentSummary: () => ({ data: undefined }),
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
const warningTitle = "서비스 기간 밖에 기록된 회차가 있어요";
const statusPath = "desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_content_item_status";

function renderPage(row: Client) {
  mockClients = [row];
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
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

it("replaces both the status badge and overflow count without intercepting row selection", () => {
  renderPage({ ...client, servicePeriodMismatch: true });

  const row = clientRow();
  const symbol = within(row).getByRole("img", { name: warningTitle });
  expect(symbol).toHaveAttribute("data-component", `${statusPath}_period-mismatch-warning`);
  expect(symbol.parentElement).toHaveAttribute("data-component", statusPath);
  expect(symbol.parentElement?.children).toHaveLength(1);
  expect(row.querySelector('[data-slot="status-badge"]')).not.toBeInTheDocument();
  expect(within(row).queryByText("+1")).not.toBeInTheDocument();
  expect(within(row).queryByText(/^\+\d+$/)).not.toBeInTheDocument();
  expect(within(row).getByText("강남구")).toBeVisible();

  fireEvent.click(symbol);
  expect(row).toHaveAttribute("aria-pressed", "true");
});

it("renders the same real badge and overflow markup when the flag is false or absent", () => {
  const setRow = renderPage({ ...client, servicePeriodMismatch: false });

  function expectExistingStatus() {
    const row = clientRow();
    expect(within(row).getByText("진행중")).toHaveAttribute("data-slot", "status-badge");
    expect(within(row).getByText("+1")).toHaveAttribute("data-component", `${statusPath}_badges_more`);
    expect(within(row).queryByRole("img", { name: warningTitle })).not.toBeInTheDocument();
    return row.innerHTML;
  }

  const falseMarkup = expectExistingStatus();
  setRow(client);
  expect(expectExistingStatus()).toBe(falseMarkup);
});
