import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { UnlinkedDocumentsCard, UnlinkedDocumentsPanel } from "@/components/app/clients/UnlinkedDocuments";
import { eformsignApi } from "@/services/api";

const mockUseInfiniteContracts = jest.fn();
jest.mock("@/hooks/useInfiniteContracts", () => ({
    useInfiniteContracts: (options: unknown) => mockUseInfiniteContracts(options),
}));
jest.mock("@/features/system-templates/branch-context", () => ({
    useActiveBranchId: () => "branch-1",
    isBranchContextAligned: () => true,
}));
jest.mock("@/hooks/useBusinessDayCalendar", () => ({
    useBusinessDayCalendar: () => ({
        calendar: jest.requireActual("@/lib/date/business-days").KR_BUILTIN_CALENDAR,
    }),
}));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/services/api", () => ({
    eformsignApi: { getLinkConfirmations: jest.fn(), getDocument: jest.fn(), deleteDocument: jest.fn() },
    withEformsignReauth: (run: () => unknown) => run(),
}));
jest.mock("@/components/app/contracts/ContractDocumentPreviewModal", () => ({ ContractDocumentPreviewModal: () => null }));
jest.mock("@/components/app/contracts/ContractClientRegistrationDialog", () => ({
    ContractClientRegistrationDialog: ({ documentId }: { documentId: string }) => <div>등록 {documentId}</div>,
}));
jest.mock("@/components/app/clients/ContractLinkConfirmDialog", () => ({
    ContractLinkConfirmDialog: ({ clientId }: { clientId: number }) => <div>연결 {clientId}</div>,
}));

const getLinkConfirmations = eformsignApi.getLinkConfirmations as jest.Mock;

const document = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    document_name: "산모 계약서",
    customer_name: `고객-${id}`,
    created_date: Date.parse("2026-12-09T02:00:00.000Z"),
    updated_date: Date.parse("2026-12-09T02:00:00.000Z"),
    current_status: { status_type: "060", step_type: "05", step_index: "2", step_name: "이용자" },
    ...overrides,
});
const confirmation = (canConfirm: boolean) => ({
    documentId: "a",
    document: { name: "고객-a", birthday: null, phone: null },
    client: { id: 7, name: "QA-이서연", birthday: null, phone: null },
    differences: ["name"],
    canConfirm,
});
const result = (documents: unknown[], overrides: Record<string, unknown> = {}) => ({
    documents, totalCount: documents.length, isLoading: false, isError: false, isFetching: false,
    isFetchingNextPage: false, hasNextPage: false, fetchNextPage: jest.fn(), refetch: jest.fn(), ...overrides,
});

const wrap = (ui: React.ReactNode) =>
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const renderPanel = () => wrap(<UnlinkedDocumentsPanel data-component="panel" compactBackLabel="뒤로" />);
const cards = () => Array.from(window.document.querySelectorAll<HTMLElement>('[data-component="panel_documents_card"]'));

beforeEach(() => {
    jest.clearAllMocks();
    getLinkConfirmations.mockResolvedValue([]);
});

it("appears in the list only when an open document has no client", () => {
    mockUseInfiniteContracts.mockReturnValue(result([]));
    const { container, unmount } = wrap(<UnlinkedDocumentsCard data-component="card" isActive={false} onOpen={jest.fn()} />);
    expect(container).toBeEmptyDOMElement();
    unmount();

    const onOpen = jest.fn();
    mockUseInfiniteContracts.mockReturnValue(result([document("a")]));
    wrap(<UnlinkedDocumentsCard data-component="card" isActive={false} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: /연결 안 된 전자문서 1건/ }));
    expect(onOpen).toHaveBeenCalled();
});

it("registers a client from a contract, and offers a re-request while it waits for a signature", () => {
    mockUseInfiniteContracts.mockReturnValue(result([document("a")]));
    renderPanel();
    expect(mockUseInfiniteContracts).toHaveBeenCalledWith(expect.objectContaining({ section: "maternity", unlinked: "open" }));
    expect(screen.getByRole("button", { name: "재요청" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "이 내용으로 고객 등록" }));
    expect(screen.getByText("등록 a")).toBeInTheDocument();
});

it("links a contract to the client with the same phone", async () => {
    getLinkConfirmations.mockResolvedValue([confirmation(true)]);
    mockUseInfiniteContracts.mockReturnValue(result([document("a"), document("b")]));
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "QA-이서연 님에게 연결" }));
    expect(screen.getByText("연결 7")).toBeInTheDocument();
    expect(within(cards()[1]).queryByRole("button", { name: /님에게 연결/ })).not.toBeInTheDocument();
});

it("leaves linking to a branch manager", async () => {
    getLinkConfirmations.mockResolvedValue([confirmation(false)]);
    mockUseInfiniteContracts.mockReturnValue(result([document("a")]));
    renderPanel();
    expect(await screen.findByText("지점 관리자만 연결을 확정할 수 있습니다")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /님에게 연결/ })).not.toBeInTheDocument();
});

it("leaves a voided contract with viewing and deleting only", () => {
    mockUseInfiniteContracts.mockReturnValue(result([document("a", { display_status: "voided" })]));
    renderPanel();
    expect(within(cards()[0]).getAllByRole("button").map((button) => button.textContent)).toEqual(["문서 보기", "삭제"]);
});

it("confirms a deletion before it happens", async () => {
    mockUseInfiniteContracts.mockReturnValue(result([document("a")]));
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    expect(await screen.findByText("문서를 삭제하시겠습니까?")).toBeInTheDocument();
    expect(eformsignApi.deleteDocument).not.toHaveBeenCalled();
});

it("switches to the closed documents and loads more", () => {
    const fetchNextPage = jest.fn();
    mockUseInfiniteContracts.mockReturnValue(result([document("a")], { hasNextPage: true, fetchNextPage }));
    renderPanel();
    fireEvent.click(screen.getByText("완료·만료"));
    expect(mockUseInfiniteContracts).toHaveBeenLastCalledWith(expect.objectContaining({ unlinked: "closed" }));
    fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
    expect(fetchNextPage).toHaveBeenCalled();
});

it("never calls a failed load empty", async () => {
    mockUseInfiniteContracts.mockReturnValue(result([], { isError: true }));
    renderPanel();
    expect(screen.getByText("전자문서를 불러오지 못했습니다")).toBeInTheDocument();
    expect(screen.queryByText("연결 안 된 전자문서가 없어요")).not.toBeInTheDocument();
    expect(screen.queryByText(/0건/)).not.toBeInTheDocument();
    await waitFor(() => expect(getLinkConfirmations).toHaveBeenCalled());
});

it("still links a contract whose cancellation is only requested, without registering a new client", async () => {
    getLinkConfirmations.mockResolvedValue([confirmation(true)]);
    mockUseInfiniteContracts.mockReturnValue(result([document("a", { current_status: { status_type: "040", step_type: "05" } })]));
    renderPanel();
    expect(await screen.findByRole("button", { name: "QA-이서연 님에게 연결" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /고객 등록/ })).not.toBeInTheDocument();
});
