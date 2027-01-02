import { fireEvent, render, screen, within } from "@testing-library/react";

import { useAuthenticatedFileUrl } from "@/hooks/useAuthenticatedFileUrl";
import { useDocumentCategories } from "@/hooks/use-document-categories";
import { useDocuments, type Document } from "@/hooks/use-documents";
import { FileStorageScreen } from "./file-storage-screen";

jest.mock("@/hooks/use-documents", () => ({
  useDocuments: jest.fn(),
  getDownloadUrl: (id: string) => `/file-storage/files/${id}/download`,
}));
jest.mock("@/hooks/use-document-categories", () => ({
  useDocumentCategories: jest.fn(),
}));
jest.mock("@/hooks/useAuthenticatedFileUrl", () => ({
  useAuthenticatedFileUrl: jest.fn(),
}));

const mockedUseDocuments = jest.mocked(useDocuments);
const mockedUseDocumentCategories = jest.mocked(useDocumentCategories);

const EMPTY_TEXT = "등록된 파일이 없습니다.";
const NO_MATCH_TEXT = "검색 결과가 없습니다.";

function makeDocument(id: string, overrides: Partial<Document> = {}): Document {
  return {
    id,
    name: `계약서 ${id}.pdf`,
    description: null,
    categoryId: "contract",
    categoryLabel: "계약서",
    tags: [],
    mimeType: "application/pdf",
    fileSize: 2048,
    storagePath: `files/${id}`,
    uploadedBy: "관리자",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    visibilityScope: "branch",
    canManage: true,
    ...overrides,
  };
}

type DocumentsQueryState = Record<string, unknown>;

const LOADING: DocumentsQueryState = {
  data: undefined,
  isPending: true,
  isLoading: true,
  isError: false,
  isFetching: true,
  isPaused: false,
  status: "pending",
  fetchStatus: "fetching",
};
const PAUSED: DocumentsQueryState = {
  data: undefined,
  isPending: true,
  isLoading: false,
  isError: false,
  isFetching: false,
  isPaused: true,
  status: "pending",
  fetchStatus: "paused",
};
const FAILED: DocumentsQueryState = {
  data: undefined,
  isPending: false,
  isLoading: false,
  isError: true,
  isFetching: false,
  isPaused: false,
  status: "error",
  fetchStatus: "idle",
};

function mockDocuments(state: DocumentsQueryState, refetch = jest.fn()) {
  mockedUseDocuments.mockReturnValue({
    refetch,
    ...state,
  } as unknown as ReturnType<typeof useDocuments>);
  return refetch;
}

function success(data: Document[], overrides: DocumentsQueryState = {}): DocumentsQueryState {
  return {
    data,
    isPending: false,
    isLoading: false,
    isError: false,
    isFetching: false,
    isPaused: false,
    status: "success",
    fetchStatus: "idle",
    ...overrides,
  };
}

const DETAIL_PANE_SELECTOR = '[data-component="mobile_files_detail-sheet_stack_detail-page"]';
const STALE_TEXT = "최신 정보를 불러오지 못했습니다";

function openDetailPane(container: HTMLElement, name: string) {
  fireEvent.click(screen.getByText(name));
  const pane = container.querySelector<HTMLElement>(DETAIL_PANE_SELECTOR);
  if (!pane) throw new Error("detail pane not rendered");
  return pane;
}

describe("FileStorageScreen documents load states", () => {
  beforeEach(() => {
    jest.mocked(useAuthenticatedFileUrl).mockReturnValue({ url: null, loading: false, error: false });
    class ObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.assign(globalThis, {
      IntersectionObserver: ObserverStub,
      ResizeObserver: ObserverStub,
    });
    mockedUseDocumentCategories.mockReturnValue({
      data: [{ id: "contract", label: "계약서" }],
    } as unknown as ReturnType<typeof useDocumentCategories>);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("names the files content wrapper for the shared bottom-nav scroll layout", () => {
    mockDocuments(success([makeDocument("1")]));
    const { container } = render(<FileStorageScreen />);
    expect(container.querySelector('[data-slot="files-content"]')).toHaveClass("shell-content");
  });

  it("shows a skeleton without a visible spinner while the authenticated file preview loads", () => {
    jest.mocked(useAuthenticatedFileUrl).mockReturnValue({ url: null, loading: true, error: false });
    mockDocuments(success([makeDocument("1")]));
    const { container } = render(<FileStorageScreen />);
    const pane = openDetailPane(container, "계약서 1.pdf");
    expect(within(pane).getByRole("status", { name: "파일 불러오는 중" })).toHaveClass("sr-only");
    expect(pane.querySelector('[data-component="mobile_files_detail-panel_preview-loading_skeleton"]')).toBeInTheDocument();
    expect(within(pane).queryByText("파일을 불러오는 중입니다.")).not.toBeInTheDocument();
  });

  it("shows Korea time and the invalid-date placeholder in the file details", () => {
    mockDocuments(success([makeDocument("1", {
      createdAt: "2026-12-31T15:04:05Z",
      updatedAt: "invalid",
    })]));
    const { container } = render(<FileStorageScreen />);
    const pane = openDetailPane(container, "계약서 1.pdf");

    expect(within(pane).getByText("등록일").nextElementSibling?.textContent).toBe("2027.01.01 00:04");
    expect(within(pane).getByText("수정일").nextElementSibling?.textContent).toBe("-");
  });

  it("shows the loading skeleton and unknown counts while the documents load", () => {
    mockDocuments(LOADING);
    render(<FileStorageScreen />);

    expect(screen.getByRole("status", { name: "파일 로딩 중" })).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText(NO_MATCH_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("0개")).not.toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "전체 —" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "계약서 —" })).toBeInTheDocument();
  });

  it("keeps the card, scroller and known category mounted as documents arrive", () => {
    mockDocuments(LOADING);
    const { container, rerender } = render(<FileStorageScreen />);
    const card = container.querySelector('[data-slot="list-card"]');
    const body = container.querySelector('[data-slot="list-card-scroll"]');
    const filter = screen.getByRole("button", { name: "계약서 —" });
    expect(body?.querySelector('[data-slot="section-header"]')).toBeInTheDocument();
    expect(body?.querySelector('[data-slot="file-icon"]')).toBeInTheDocument();

    mockDocuments(success([makeDocument("1")]));
    rerender(<FileStorageScreen />);

    expect(container.querySelector('[data-slot="list-card"]')).toBe(card);
    expect(container.querySelector('[data-slot="list-card-scroll"]')).toBe(body);
    expect(screen.getByRole("button", { name: "계약서 1" })).toBe(filter);
    expect(screen.getByText("계약서 1.pdf")).toBeInTheDocument();
  });

  it("treats a paused first load (offline) exactly like loading", () => {
    mockDocuments(PAUSED);
    render(<FileStorageScreen />);

    expect(screen.getByRole("status", { name: "파일 로딩 중" })).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText(NO_MATCH_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("0개")).not.toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "전체 —" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "계약서 —" })).toBeInTheDocument();
  });

  it("shows a titled failure with retry, not the empty text or a zero count, when the load failed", () => {
    const refetch = mockDocuments(FAILED);
    render(<FileStorageScreen />);

    expect(screen.getByRole("alert")).toHaveTextContent("파일을 불러오지 못했습니다");
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText(NO_MATCH_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "파일 로딩 중" })).not.toBeInTheDocument();
    expect(screen.queryByText("0개")).not.toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "전체 —" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "계약서 —" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the upload action and search bar rendered in every no-data state", () => {
    for (const state of [LOADING, PAUSED, FAILED]) {
      mockDocuments(state);
      const { unmount } = render(<FileStorageScreen />);
      expect(screen.getByRole("link", { name: /업로드/ })).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "파일명, 고객명 검색" })).toBeInTheDocument();
      unmount();
    }
  });

  it("shows the empty text and a real zero count after a successful empty load", () => {
    mockDocuments(success([]));
    render(<FileStorageScreen />);

    expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument();
    expect(screen.getByText("0개")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /전체/ })).toHaveTextContent("0");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "파일 로딩 중" })).not.toBeInTheDocument();
  });

  it("shows the no-match text only after the documents loaded and the search leaves nothing", () => {
    mockDocuments(success([makeDocument("1")]));
    render(<FileStorageScreen />);

    expect(screen.getByText("계약서 1.pdf")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "파일명, 고객명 검색" }), {
      target: { value: "존재하지않는검색어" },
    });
    expect(screen.getByText(NO_MATCH_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the rows and shows exactly one inline notice when a refetch fails over cached documents", () => {
    const refetch = mockDocuments(success([makeDocument("1")], { isError: true, status: "error" }));
    render(<FileStorageScreen />);

    expect(screen.getByText("계약서 1.pdf")).toBeInTheDocument();
    expect(screen.getByText("1개")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("disables the notice retry while the refetch is in flight", () => {
    mockDocuments(success([makeDocument("1")], { isError: true, isFetching: true, status: "error" }));
    render(<FileStorageScreen />);

    expect(screen.getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
  });

  it("shows the empty text plus the inline notice when a refetch fails over a cached empty list", () => {
    mockDocuments(success([], { isError: true, status: "error" }));
    render(<FileStorageScreen />);

    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument();
    expect(screen.getByText("0개")).toBeInTheDocument();
  });

  it("does not change what a paused refetch over cached documents renders", () => {
    mockDocuments(success([makeDocument("1")], { isPaused: true, fetchStatus: "paused" }));
    render(<FileStorageScreen />);

    expect(screen.getByText("계약서 1.pdf")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "파일 로딩 중" })).not.toBeInTheDocument();
  });

  it("shows the cached file and an inline notice with retry in the open detail when a refetch fails", () => {
    const refetch = mockDocuments(success([makeDocument("1")], { isError: true, status: "error" }));
    const { container } = render(<FileStorageScreen />);
    const pane = openDetailPane(container, "계약서 1.pdf");

    expect(within(pane).getAllByText("계약서 1.pdf").length).toBeGreaterThan(0);
    expect(within(pane).getByRole("alert")).toHaveTextContent(STALE_TEXT);
    // The list behind the sheet keeps its own notice: two panes, two alerts.
    expect(screen.getAllByRole("alert")).toHaveLength(2);

    fireEvent.click(within(pane).getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("disables the detail notice retry while the refetch is in flight", () => {
    mockDocuments(success([makeDocument("1")], { isError: true, isFetching: true, status: "error" }));
    const { container } = render(<FileStorageScreen />);
    const pane = openDetailPane(container, "계약서 1.pdf");

    expect(within(pane).getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
  });

  it("shows no notice in the open detail after a successful load", () => {
    mockDocuments(success([makeDocument("1")]));
    const { container } = render(<FileStorageScreen />);
    const pane = openDetailPane(container, "계약서 1.pdf");

    expect(within(pane).getAllByText("계약서 1.pdf").length).toBeGreaterThan(0);
    expect(pane.querySelector('[role="alert"]')).toBeNull();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the notice in the list only, and none in the detail pane, while no file is open", () => {
    mockDocuments(success([makeDocument("1")], { isError: true, status: "error" }));
    const { container } = render(<FileStorageScreen />);

    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent(STALE_TEXT);
    expect(container.querySelector(`${DETAIL_PANE_SELECTOR} [role="alert"]`)).toBeNull();
  });
});
