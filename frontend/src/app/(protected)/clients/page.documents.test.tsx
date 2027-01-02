import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import ClientsPage from "./page";

const mockDirectory = jest.fn();
const mockSearchParams = new URLSearchParams();
const mockRouter = { replace: jest.fn(), push: jest.fn() };
let mockRole = "owner";
let queryClient: QueryClient;

const mockClients = [
  { id: 1, name: "QA-검토", serviceStatus: "active" },
  { id: 2, name: "QA-없음", serviceStatus: "active" },
];

jest.mock("next/navigation", () => ({
  usePathname: () => "/clients",
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}));
jest.mock("use-debounce", () => ({ useDebounce: <T,>(value: T) => [value] }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ role: mockRole }) }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({}) }));
jest.mock("@/features/system-templates/branch-context", () => ({ useActiveBranchId: () => "b1" }));
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useClientDirectory: (options: { documentFilter?: string }) => {
    mockDirectory(options);
    const clients = options.documentFilter === "expired" ? [] : options.documentFilter ? [mockClients[0]] : mockClients;
    return {
      clients,
      data: {},
      matchedTotal: clients.length,
      isBranchContextReady: true,
      isSuccessfulEmpty: clients.length === 0,
    };
  },
  useClientDocumentSummary: () => ({
    data: {
      counts: { review: 1, pending: 4, expired: 0 },
      clients: [{ clientId: 1, contractReview: true, serviceRecordReview: false, pending: false, expired: false }],
    },
  }),
  useClientListSummary: () => ({}),
  useDeleteClient: () => ({}),
  useClient: () => ({ isBranchContextReady: true }),
}));
jest.mock("@/features/clients/hooks/use-send-client-receipt", () => ({ useSendClientReceipt: () => ({}) }));
jest.mock("@/components/app/clients/ServiceRecordMissingStatMini", () => ({ ServiceRecordMissingStatMini: () => null }));
jest.mock("@/components/app/clients/ClientDetailPanel", () => ({
  ClientDetailPanel: ({ client }: { client: { name: string } }) => <div>상세 {client.name}</div>,
}));
jest.mock("@/components/app/clients/ClientAutomationsManager", () => ({
  ClientAutomationsManager: () => <div>자동화 화면</div>,
}));
jest.mock("@/components/app/contracts/EformsignBackupHistory", () => ({
  EformsignBackupHistory: () => <div>백업 화면</div>,
}));
jest.mock("@/components/app/clients/UnlinkedDocuments", () => ({
  UnlinkedDocumentsCard: ({ onOpen }: { onOpen: () => void }) => <button onClick={onOpen}>연결 안 된 전자문서 2건</button>,
  UnlinkedDocumentsPanel: () => <div>연결 안 된 전자문서 화면</div>,
}));

beforeEach(() => {
  mockRole = "owner";
  mockDirectory.mockClear();
});
afterEach(() => queryClient.clear());

function renderPage() {
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  render(<QueryClientProvider client={queryClient}><ClientsPage /></QueryClientProvider>);
}

const documentChips = () => within(screen.getByRole("group", { name: "문서" }));

it("filters the clients by their documents and says what the count is", () => {
  renderPage();
  expect(mockDirectory).toHaveBeenLastCalledWith(expect.objectContaining({ documentFilter: undefined }));

  fireEvent.click(documentChips().getByRole("button", { name: /^검토 필요/ }));

  expect(mockDirectory).toHaveBeenLastCalledWith(expect.objectContaining({ documentFilter: "review" }));
  expect(screen.getByText("검토 필요 1명")).toBeInTheDocument();
  expect(screen.queryByText("QA-없음")).not.toBeInTheDocument();
});

it("shows how many clients each document filter has", () => {
  renderPage();
  expect(documentChips().getByRole("button", { name: /^검토 필요/ })).toHaveTextContent("1");
  expect(documentChips().getByRole("button", { name: /^서명 대기/ })).toHaveTextContent("4");
});

it("explains an empty document filter", () => {
  renderPage();
  fireEvent.click(documentChips().getByRole("button", { name: /^만료/ }));
  expect(screen.getByText("계약서가 만료된 고객이 없어요")).toBeInTheDocument();

  // With a tab on top, the filter alone may still have clients.
  fireEvent.click(screen.getByRole("button", { name: "완료" }));
  expect(screen.getByText("조건에 맞는 고객이 없어요")).toBeInTheDocument();
});

it("opens the unlinked documents and leaves them when a client is selected", () => {
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "연결 안 된 전자문서 2건" }));
  expect(screen.getByText("연결 안 된 전자문서 화면")).toBeInTheDocument();

  fireEvent.click(screen.getByText("QA-검토"));
  expect(screen.queryByText("연결 안 된 전자문서 화면")).not.toBeInTheDocument();
  expect(screen.getByText("상세 QA-검토")).toBeInTheDocument();
});

it("hides the unlinked documents while a document filter or a search narrows the list", () => {
  renderPage();
  fireEvent.click(documentChips().getByRole("button", { name: /^검토 필요/ }));
  expect(screen.queryByRole("button", { name: /연결 안 된 전자문서/ })).not.toBeInTheDocument();

  fireEvent.click(documentChips().getByRole("button", { name: /^전체/ }));
  fireEvent.click(screen.getByRole("button", { name: /검색/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "QA" } });
  expect(screen.queryByRole("button", { name: /연결 안 된 전자문서/ })).not.toBeInTheDocument();
});

it("offers the document backups to the head office only", () => {
  renderPage();
  fireEvent.click(screen.getAllByRole("button", { name: "문서 백업" })[0]);
  expect(screen.getByText("백업 화면")).toBeInTheDocument();
  expect(screen.queryByText("자동화 화면")).not.toBeInTheDocument();
});

it("keeps the document backups away from a branch user", () => {
  mockRole = "user";
  renderPage();
  expect(screen.queryByRole("button", { name: "문서 백업" })).not.toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: "자동화" })[0]);
  expect(screen.getByText("자동화 화면")).toBeInTheDocument();
});
