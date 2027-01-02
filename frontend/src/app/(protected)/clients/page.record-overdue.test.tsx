import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { Client } from "@/lib/client/types";
import { STATUS_SURFACE } from "@/components/app/ui/status-surface";
import ClientsPage from "./page";

let mockClients: Client[];
let queryClient: QueryClient;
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

const recordIncompleteBadge = {
  key: "service_status", label: "기록 미완료", status: "recordIncomplete", tone: "warning", priority: 1,
} as const;
const recordIncompleteClient: Client = {
  ...client,
  serviceStatus: "completed",
  serviceRecordOverdue: true,
  badges: [recordIncompleteBadge, { key: "breast_pump", label: "유축기", status: "breastPump", tone: "neutral", priority: 2 }],
};

it("shows the 기록 미완료 badge in the warning tone and no warning triangle, and still selects the row", () => {
  renderPage(recordIncompleteClient);

  const row = clientRow();
  const badge = within(row).getByText("기록 미완료");
  expect(badge).toHaveAttribute("data-slot", "status-badge");
  expect(badge).toHaveClass(...STATUS_SURFACE.warning.split(" "));
  expect(badge.closest('[data-source-component="ClientListStatus"]')).toHaveAttribute("data-component", `${statusPath}_badges`);
  expect(within(row).queryByRole("img", { name: overdueLabel })).not.toBeInTheDocument();
  expect(row.querySelector('[data-slot="warning-triangle-icon"]')).not.toBeInTheDocument();
  expect(within(row).getByText("+1")).toBeInTheDocument();
  // The avatar follows the badge tone.
  expect(row.querySelector('[data-component$="_content_item_icon"]')).toHaveClass(...STATUS_SURFACE.warning.split(" "));

  expect(row).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(badge);
  expect(row).toHaveAttribute("aria-pressed", "true");
});

it("keeps the period-mismatch warning ahead of the 기록 미완료 badge", () => {
  renderPage({ ...recordIncompleteClient, servicePeriodMismatch: true });

  const row = within(clientRow());
  expect(row.getByRole("img", { name: "서비스 기간 밖에 기록된 회차가 있어요" })).toBeInTheDocument();
  expect(row.queryByText("기록 미완료")).not.toBeInTheDocument();
});

it("shows a normal completed row as 완료 with the success tone and no 기록 미완료", () => {
  renderPage({
    ...client,
    serviceStatus: "completed",
    badges: [{ key: "service_status", label: "완료", status: "completed", tone: "success", priority: 1 }],
  });

  const row = clientRow();
  const badge = within(row).getByText("완료");
  expect(badge).toHaveAttribute("data-slot", "status-badge");
  expect(badge).toHaveClass(...STATUS_SURFACE.success.split(" "));
  expect(within(row).queryByText("기록 미완료")).not.toBeInTheDocument();
  expect(within(row).queryByRole("img", { name: overdueLabel })).not.toBeInTheDocument();
});

it("leads with the mismatch icon and counts the 기록 미완료 badge in the overflow when the contract info also mismatches", () => {
  renderPage({
    ...recordIncompleteClient,
    badges: [
      ...(recordIncompleteClient.badges ?? []),
      { key: "contract_info_mismatch", status: "review", label: "정보 불일치", tone: "warning", priority: 5 },
    ],
  });

  const row = within(clientRow());
  expect(row.getByRole("img", { name: mismatchLabel })).toBeInTheDocument();
  expect(row.getByText("+2")).toBeInTheDocument();
  expect(row.queryByRole("img", { name: overdueLabel })).not.toBeInTheDocument();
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
