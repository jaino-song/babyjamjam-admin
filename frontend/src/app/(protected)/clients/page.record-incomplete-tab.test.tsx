import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import ClientsPage from "./page";

const mockDirectory = jest.fn();
const mockSearchParams = new URLSearchParams();
const mockRouter = { replace: jest.fn() };
let queryClient: QueryClient;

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
  useClientDirectory: (options: unknown) => {
    mockDirectory(options);
    return { clients: [], isBranchContextReady: true };
  },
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

afterEach(() => {
  queryClient.clear();
  mockDirectory.mockClear();
});

function renderPage() {
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  render(<QueryClientProvider client={queryClient}><ClientsPage /></QueryClientProvider>);
}

function tabButtons() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[data-slot="list-panel-tab-button"]'));
}

it("offers the 기록 미완료 tab between 진행중 and 완료", () => {
  renderPage();

  expect(tabButtons().map((button) => button.textContent)).toEqual([
    "전체", "예약 전", "대기", "교체 요청", "진행중", "기록 미완료", "완료", "중단",
  ]);
});

it("asks the directory for tab record_incomplete when the tab is selected, and for all by default", () => {
  renderPage();
  expect(mockDirectory).toHaveBeenLastCalledWith(expect.objectContaining({ tab: "all" }));

  fireEvent.click(screen.getByRole("button", { name: "기록 미완료" }));

  expect(mockDirectory).toHaveBeenLastCalledWith(expect.objectContaining({ tab: "record_incomplete" }));
});
