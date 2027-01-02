import { createProblemDetails } from "@babyjamjam/shared";
import type { EformsignDocument } from "@babyjamjam/shared/types/eformsign";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { queryRootsForKinds } from "@/lib/realtime/entity-query-keys";

import { openAuthenticatedEventSource } from "@/lib/api/authenticated-fetch";

import ContractsPage from "./page";

// Rule 계약-05: the contracts list carries an entry point for contracts that need a link confirmation,
// shown only while the maternity (산모 계약서) section is active. These tests mount the REAL page with
// module mocks for its data hooks; the notice itself is stubbed (it has its own tests).

const mockUseInfiniteContracts = jest.fn();
const mockServiceRecordTemplateId = jest.fn();
const mockStatusCounts = jest.fn();
const mockNotice = jest.fn();
const mockDeleteDocument = jest.fn();
const mockGetDocument = jest.fn();
const mockGetDocumentClientNames = jest.fn();
const mockFinalizeHeadless = jest.fn();

jest.mock("@/components/app/contracts/contract-link-confirmations-notice", () => ({
  ContractLinkConfirmationsNotice: (props: { "data-component": string; branchId: string | null }) => {
    mockNotice(props);
    return <div data-testid="link-confirmations-notice" data-component={props["data-component"]} />;
  },
}));
jest.mock("@/hooks/useInfiniteContracts", () => ({
  CONTRACTS_NEXT_PAGE_SIZE: 6,
  useInfiniteContracts: (...args: unknown[]) => mockUseInfiniteContracts(...args),
}));

jest.mock("@/hooks/useEformsignAuth", () => ({
  useEformsignAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));
jest.mock("@/hooks/useEformsignDocumentEvents", () => ({ useEformsignDocumentEvents: () => undefined }));
jest.mock("@/hooks/useEformsignDocuments", () => ({
  eformsignQueryKeys: { documents: () => ["eformsign-documents"] },
  useDeleteEformsignDocument: () => ({ isPending: false, mutateAsync: mockDeleteDocument }),
}));
jest.mock("@/hooks/useEformsign", () => ({
  useEformsign: () => ({ isLoaded: false, openDocument: jest.fn() }),
}));
jest.mock("@/hooks/useEmployees", () => ({ useEmployees: () => ({ data: [] }) }));
jest.mock("@/hooks/useListInfiniteScroll", () => ({
  useListInfiniteScroll: () => ({
    visibleCount: 9,
    isInitialLoad: false,
    hasMore: false,
    sentinelRef: { current: null },
    scrollContainerRef: { current: null },
    loadMore: jest.fn(),
  }),
}));
jest.mock("@/hooks/useBusinessDayCalendar", () => ({
  useBusinessDayCalendar: () => ({ calendar: jest.requireActual("@/lib/date/business-days").KR_BUILTIN_CALENDAR }),
}));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({ data: null }) }));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/hooks/useVoucherData", () => ({ useAllVoucherPriceInfos: () => ({ data: [] }) }));
jest.mock("@/hooks/useContractClientRegistration", () => ({
  useContractClientRegistration: () => ({
    handleOpenClientFromContract: jest.fn(),
    isClientRegistrationPending: false,
  }),
}));
jest.mock("@/lib/messages/logs", () => ({ fetchAllMessageLogs: () => Promise.resolve([]) }));
jest.mock("@/lib/api/authenticated-fetch", () => ({
  openAuthenticatedEventSource: jest.fn(),
  authenticatedFetch: (input: string, init: RequestInit) => global.fetch(input, init),
}));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
jest.mock("next/dynamic", () => () => () => null);
jest.mock("@/stores/client-dialog-store", () => ({
  useClientDialogStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ clearPrefillClient: jest.fn() }),
}));
jest.mock("@/stores/form-store", () => ({
  useFormStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ prefillFromContract: jest.fn() }),
}));
jest.mock("@/services/api", () => {
  const actual = jest.requireActual("@/services/api");
  return {
    ...actual,
    settingsApi: {
      ...actual.settingsApi,
      getContractAutomationPolicies: async () => ({ autoFinalize: { enabled: false, graceDays: 0, maxAttempts: 1 } }),
    },
    eformsignApi: {
      ...actual.eformsignApi,
      getServiceRecordTemplateId: (...args: unknown[]) => mockServiceRecordTemplateId(...args),
      getStatusCounts: (...args: unknown[]) => mockStatusCounts(...args),
      getDocumentClientNames: () => mockGetDocumentClientNames(),
      finalizeHeadless: (...args: unknown[]) => mockFinalizeHeadless(...args),
      getDocument: (...args: unknown[]) => mockGetDocument(...args),
    },
  };
});

const NOTICE_DC = "mobile_contracts_detail-sheet_stack_list-page_content_link-confirmations";

function listState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: { pages: [{ documents: [], total_rows: 0 }] },
    documents: [],
    totalRows: 0,
    branchId: "branch-1",
    isLoading: false,
    isSuccess: true,
    isError: false,
    isRefetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    isLoadMoreError: false,
    refetch: jest.fn().mockResolvedValue(undefined),
    fetchNextPage: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

let queryClient: QueryClient;

function mountPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ContractsPage />
    </QueryClientProvider>,
  );
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockServiceRecordTemplateId.mockResolvedValue({ templateId: "svc-template", templateIds: ["svc-template"] });
  mockStatusCounts.mockResolvedValue({ documents: [] });
  mockGetDocumentClientNames.mockResolvedValue([]);
  mockUseInfiniteContracts.mockReturnValue(listState());
});

afterEach(() => queryClient.clear());

describe("ContractsPage link-confirmation entry point (계약-05)", () => {
  it("renders the notice between the section nav and the list card while the maternity section is active", async () => {
    mountPage();
    await settle();

    const notice = screen.getByTestId("link-confirmations-notice");
    expect(notice).toHaveAttribute("data-component", NOTICE_DC);
    expect(mockNotice).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: "branch-1" }));
    const nav = document.querySelector('[data-component$="_list-page_content_section-nav"]') as HTMLElement;
    const card = document.querySelector('[data-component$="_list-page_content_list-card"]') as HTMLElement;
    expect(nav.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("adds the real document job notice beside link confirmations only on the maternity list", async () => {
    const originalFetch = global.fetch;
    const date = "2026-12-30T05:30:00.000Z";
    global.fetch = jest.fn(async () => ({
      status: 200,
      json: async () => ({
        requiresAttention: [{
          jobId: "e9226841-8628-41b2-85c3-d3e716dc7500",
          documentKind: "service_contract",
          source: "staff",
          status: "failed",
          jobType: "create_document",
          clientName: "실패 테스트 고객",
          attempts: 3,
          createdAt: date,
          startedAt: date,
          completedAt: date,
          updatedAt: date,
          recoveryKind: "verify_result",
          recoveryPresentation: "iframe",
          failureReasonCode: null,
          claimed: false,
        }],
      }),
    } as Response));
    document.cookie = "selected_branch_id=branch-1; path=/";
    const view = mountPage();
    try {
      const notice = await screen.findByRole("button", { name: "문서 처리 실패 1건" });
      const nav = document.querySelector('[data-component$="_list-page_content_section-nav"]')!;
      const link = screen.getByTestId("link-confirmations-notice");
      const card = document.querySelector('[data-component$="_list-page_content_list-card"]')!;
      expect(nav.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(notice.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(link.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(global.fetch).toHaveBeenCalledWith("/api/eformsign-docs/jobs", expect.objectContaining({
        headers: { "x-expected-branch-id": "branch-1" },
      }));

      fireEvent.click(screen.getByRole("button", { name: "제공기록지" }));
      expect(screen.queryByRole("button", { name: /문서 처리 실패/ })).toBeNull();
      expect(screen.queryByTestId("link-confirmations-notice")).toBeNull();
    } finally {
      view.unmount();
      document.cookie = "selected_branch_id=; Max-Age=0; path=/";
      global.fetch = originalFetch;
    }
  });

  it("does not render the notice in the service-records section, and renders it again on return", async () => {
    mountPage();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: "제공기록지" }));
    await settle();
    expect(screen.queryByTestId("link-confirmations-notice")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "산모 계약서" }));
    await settle();
    expect(screen.getByTestId("link-confirmations-notice")).toBeInTheDocument();
  });

  it("does not render the notice in the automations section", async () => {
    mountPage();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: "자동화" }));
    await settle();
    expect(screen.queryByTestId("link-confirmations-notice")).toBeNull();
  });
});

it("opens the contract delete modal with the full warning and question in one paragraph", async () => {
  const document = {
    id: "doc-to-delete",
    document_number: "DOC-1",
    document_name: "삭제 대상 계약서",
    template: { id: "contract-template", name: "산모 계약서" },
    created_date: Date.UTC(2026, 10, 1),
    updated_date: Date.UTC(2026, 10, 1),
    fields: [{ id: "이용자 성명", value: "삭제대상 고객" }],
    current_status: { status_type: "002", step_recipients: [{ recipient_type: "signer", name: "삭제대상 고객" }] },
  };
  mockUseInfiniteContracts.mockReturnValue(listState({
    documents: [document],
    data: { pages: [{ documents: [document], total_rows: 1 }] },
    totalRows: 1,
  }));
  mockGetDocument.mockResolvedValue(document);
  mountPage();
  await settle();
  const user = userEvent.setup();
  await user.click(screen.getByText("삭제대상 고객"));
  await user.click(await screen.findByRole("button", { name: "계약 옵션" }));
  await user.click(await screen.findByRole("menuitem", { name: "삭제" }));

  expect(await screen.findByRole("dialog", { name: "계약서 삭제" })).toHaveAccessibleDescription(
    "전자문서가 취소되어 수신자가 더 이상 서명할 수 없어요. 복구할 수 없어요. 계약서를 삭제할까요?",
  );
});

describe("review dialog end date", () => {
  const endDateInput = () => window.document.getElementById("mobile_contracts_finalize-dialog_end-date-field_input");
  const clientSummary = (clientEndDate: string | null) => [{
    documentId: "doc-review", clientId: 1, clientName: "검토대상 고객", clientPhone: null, providerName: null, clientEndDate,
  }];

  async function openReviewDialog() {
    const document = {
      id: "doc-review",
      document_number: "DOC-2",
      document_name: "검토할 계약서",
      template: { id: "contract-template", name: "산모 계약서" },
      created_date: Date.UTC(2026, 11, 8),
      updated_date: Date.UTC(2026, 11, 22),
      fields: [
        { id: "이용자 성명", value: "검토대상 고객" },
        { id: "계약 종료 년도", value: "26" },
        { id: "계약 종료 월", value: "12" },
        { id: "계약 종료 일", value: "18" },
      ],
      display_status: "review",
      current_status: { status_type: "070", step_type: "06", step_name: "검토자 1", step_recipients: [] },
    };
    mockUseInfiniteContracts.mockReturnValue(listState({
      documents: [document],
      data: { pages: [{ documents: [document], total_rows: 1 }] },
      totalRows: 1,
    }));
    mockGetDocument.mockResolvedValue(document);
    mountPage();
    await settle();
    const user = userEvent.setup();
    await user.click(screen.getByText("검토대상 고객"));
    await user.click(await screen.findByRole("button", { name: "검토하기" }));
    await screen.findByText("계약을 완료 처리하기 전에 서비스 종료일을 확인해주세요.");
    return user;
  }

  it.each([
    ["the client's final end date", "2026-12-21", "261221"],
    ["the contract's own date when the server sends no client end date", null, "261218"],
  ])("opens with %s", async (_label, clientEndDate, expected) => {
    mockGetDocumentClientNames.mockResolvedValue(clientSummary(clientEndDate));
    await openReviewDialog();
    expect(endDateInput()).toHaveValue(expected);
  });

  it("keeps Shift+Tab inside the dialog and wraps from the end date to the confirm button", async () => {
    mockGetDocumentClientNames.mockResolvedValue(clientSummary("2026-12-21"));
    const user = await openReviewDialog();
    await waitFor(() => expect(endDateInput()).toHaveValue("261221"));
    const dialog = screen.getByRole("dialog", { name: "최종 확인" });
    expect(endDateInput()).toHaveFocus();

    await user.tab({ shift: true });
    expect(dialog).toContainElement(window.document.activeElement as HTMLElement);
    expect(window.document.activeElement).toBe(within(dialog).getByRole("button", { name: "완료" }));

    await user.tab({ shift: true });
    expect(window.document.activeElement).toBe(within(dialog).getByRole("button", { name: "취소" }));
    await user.tab({ shift: true });
    expect(window.document.activeElement).toBe(endDateInput());
  });

  it("dismisses on Escape and leaves the parent detail sheet visible", async () => {
    mockGetDocumentClientNames.mockResolvedValue(clientSummary("2026-12-21"));
    const user = await openReviewDialog();
    expect(screen.getByRole("dialog", { name: "최종 확인" })).toBeInTheDocument();

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "최종 확인" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "검토하기" })).toBeVisible();
    expect(screen.getAllByText("검토대상 고객").length).toBeGreaterThan(0);
  });

  it("holds completion until the client's end date arrives, then fills it in", async () => {
    let resolveSummaries: (value: unknown) => void = () => undefined;
    mockGetDocumentClientNames.mockReturnValue(new Promise((resolve) => { resolveSummaries = resolve; }));
    await openReviewDialog();
    expect(endDateInput()).toHaveValue("");
    expect(screen.getByRole("button", { name: "완료" })).toBeDisabled();

    resolveSummaries(clientSummary("2026-12-21"));
    await waitFor(() => expect(endDateInput()).toHaveValue("261221"));
    expect(screen.getByRole("button", { name: "완료" })).toBeEnabled();
  });

  it("keeps a date the staff typed when the client's end date arrives later", async () => {
    let resolveSummaries: (value: unknown) => void = () => undefined;
    mockGetDocumentClientNames.mockReturnValue(new Promise((resolve) => { resolveSummaries = resolve; }));
    const user = await openReviewDialog();
    await user.type(endDateInput() as HTMLElement, "261220");
    expect(screen.getByRole("button", { name: "완료" })).toBeEnabled();

    resolveSummaries(clientSummary("2026-12-21"));
    await settle();
    expect(endDateInput()).toHaveValue("261220");
  });
});

describe("review dialog end date freshness", () => {
  beforeEach(() => {
    jest.mocked(openAuthenticatedEventSource).mockResolvedValue({ addEventListener: jest.fn(), close: jest.fn() } as never);
  });

  const endDateInput = () => window.document.getElementById("mobile_contracts_finalize-dialog_end-date-field_input");
  const summaries = (clientEndDate: string) => [{
    documentId: "doc-review", clientId: 1, clientName: "검토대상 고객", clientPhone: null, providerName: null, clientEndDate,
  }];
  const deferred = () => {
    let resolve!: (value: unknown) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise((finish, fail) => { resolve = finish; reject = fail; });
    return { promise, resolve, reject };
  };

  async function openReview() {
    const document = {
      id: "doc-review",
      document_number: "DOC-2",
      document_name: "검토할 계약서",
      template: { id: "contract-template", name: "산모 계약서" },
      created_date: Date.UTC(2026, 11, 8),
      updated_date: Date.UTC(2026, 11, 22),
      fields: [
        { id: "이용자 성명", value: "검토대상 고객" },
        { id: "계약 종료 년도", value: "26" },
        { id: "계약 종료 월", value: "12" },
        { id: "계약 종료 일", value: "18" },
      ],
      display_status: "review",
      current_status: { status_type: "070", step_type: "06", step_name: "검토자 1", step_recipients: [] },
    };
    mockUseInfiniteContracts.mockReturnValue(listState({
      documents: [document],
      data: { pages: [{ documents: [document], total_rows: 1 }] },
      totalRows: 1,
    }));
    mockGetDocument.mockResolvedValue(document);
    mountPage();
    await settle();
    const user = userEvent.setup();
    await user.click(screen.getByText("검토대상 고객"));
    await user.click(await screen.findByRole("button", { name: "검토하기" }));
    await screen.findByText("계약을 완료 처리하기 전에 서비스 종료일을 확인해주세요.");
    return user;
  }

  it("reads the client's end date again on opening, holds completion until it arrives, then shows it", async () => {
    const refetched = deferred();
    mockGetDocumentClientNames.mockResolvedValueOnce(summaries("2026-12-21")).mockReturnValueOnce(refetched.promise);
    await openReview();

    expect(mockGetDocumentClientNames).toHaveBeenCalledTimes(2);
    expect(endDateInput()).toHaveValue("");
    expect(screen.getByRole("button", { name: "완료" })).toBeDisabled();

    await act(async () => refetched.resolve(summaries("2026-12-24")));
    await waitFor(() => expect(endDateInput()).toHaveValue("261224"));
    expect(screen.getByRole("button", { name: "완료" })).toBeEnabled();
  });

  it("follows a client change that arrives while the dialog is open", async () => {
    mockGetDocumentClientNames.mockResolvedValue(summaries("2026-12-21"));
    await openReview();
    await waitFor(() => expect(endDateInput()).toHaveValue("261221"));

    const changed = deferred();
    mockGetDocumentClientNames.mockReturnValueOnce(changed.promise);
    // What the realtime stream does for a `client` event.
    act(() => {
      for (const queryKey of queryRootsForKinds(["client"])) void queryClient.invalidateQueries({ queryKey });
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "완료" })).toBeDisabled());
    await act(async () => changed.resolve(summaries("2026-12-26")));

    await waitFor(() => expect(endDateInput()).toHaveValue("261226"));
    expect(screen.getByRole("button", { name: "완료" })).toBeEnabled();
  });

  it("keeps a date the staff typed while the refetch settles", async () => {
    const refetched = deferred();
    mockGetDocumentClientNames.mockResolvedValueOnce(summaries("2026-12-21")).mockReturnValueOnce(refetched.promise);
    const user = await openReview();
    await user.type(endDateInput() as HTMLElement, "261220");
    expect(screen.getByRole("button", { name: "완료" })).toBeEnabled();

    await act(async () => refetched.resolve(summaries("2026-12-24")));
    await settle();
    expect(endDateInput()).toHaveValue("261220");
  });

  it("keeps the cached client end date when the refetch fails, and completes with it", async () => {
    const refetched = deferred();
    mockGetDocumentClientNames.mockResolvedValueOnce(summaries("2026-12-21")).mockReturnValueOnce(refetched.promise);
    mockFinalizeHeadless.mockResolvedValue({ success: true });
    await openReview();
    expect(screen.getByRole("button", { name: "완료" })).toBeDisabled();

    await act(async () => refetched.reject(new Error("summaries unavailable")));
    await waitFor(() => expect(screen.getByRole("button", { name: "완료" })).toBeEnabled());
    expect(endDateInput()).toHaveValue("261221");

    fireEvent.click(screen.getByRole("button", { name: "완료" }));
    await waitFor(() => expect(mockFinalizeHeadless).toHaveBeenCalledWith("doc-review", "2026-12-21", expect.any(String)));
  });

  it("falls back to the contract's own date when the first load failed and nothing is cached", async () => {
    mockGetDocumentClientNames.mockRejectedValue(new Error("summaries unavailable"));
    await openReview();

    await waitFor(() => expect(endDateInput()).toHaveValue("261218"));
    expect(screen.getByRole("button", { name: "완료" })).toBeEnabled();
  });

  it("reads the summary again when the field-error link reopens the dialog after a rejected completion", async () => {
    mockGetDocumentClientNames.mockResolvedValue(summaries("2026-12-21"));
    mockFinalizeHeadless.mockRejectedValue({
      response: {
        status: 400,
        data: createProblemDetails({
          code: "VALIDATION_FAILED",
          requestId: "req-end-date",
          outcome: "NOT_APPLIED",
          errors: [{ pointer: "/endDate", code: "INVALID_FORMAT", detail: "입력 형식이 올바르지 않아요." }],
        }),
      },
    });
    const user = await openReview();
    await waitFor(() => expect(endDateInput()).toHaveValue("261221"));
    await user.click(screen.getByRole("button", { name: "완료" }));
    const link = await screen.findByRole("link", { name: /서비스 종료일: 입력 형식이 올바르지 않아요/ });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "최종 확인" })).not.toBeInTheDocument());
    mockGetDocumentClientNames.mockClear();
    mockGetDocumentClientNames.mockResolvedValue(summaries("2026-12-24"));

    await user.click(link);

    await waitFor(() => expect(mockGetDocumentClientNames).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(endDateInput()).toHaveValue("261224"));
    expect(screen.getByRole("button", { name: "완료" })).toBeEnabled();
  });

  it("submits nothing when a refetch starts in the same tick as the click", async () => {
    mockGetDocumentClientNames.mockResolvedValue(summaries("2026-12-21"));
    await openReview();
    await waitFor(() => expect(endDateInput()).toHaveValue("261221"));
    const confirm = screen.getByRole("button", { name: "완료" });
    expect(confirm).toBeEnabled();
    const changed = deferred();
    mockGetDocumentClientNames.mockReturnValueOnce(changed.promise);

    await act(async () => {
      void queryClient.invalidateQueries({ queryKey: ["eformsign-doc-client-names"] });
      expect(confirm).toBeEnabled();
      fireEvent.click(confirm);
    });

    expect(mockFinalizeHeadless).not.toHaveBeenCalled();
    await act(async () => changed.resolve(summaries("2026-12-26")));
    await waitFor(() => expect(endDateInput()).toHaveValue("261226"));
  });
});

describe("ContractsPage mutation error alert", () => {
  const contract: EformsignDocument = {
    id: "contract-1",
    document_number: "1",
    document_name: "테스트 계약서",
    template: { id: "contract-template", name: "산모 계약서" },
    creator: { recipient_type: "member", name: "테스트 작성자" },
    last_editor: { recipient_type: "member", name: "테스트 작성자" },
    created_date: Date.UTC(2026, 6, 10),
    updated_date: Date.UTC(2026, 6, 10),
    current_status: {
      status_type: "003", status_doc_type: "", status_doc_detail: "",
      step_type: "", step_index: "", step_name: "", step_recipients: [],
      step_group: 0, expired_date: 0, _expired: false,
    },
    fields: [], next_status: [], previous_status: [], histories: [], recipients: [], detail_template_info: [],
  };

  it.each([
    {
      kind: "transport failure",
      failure: new Error("transport failed"),
      message: "에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.",
      guidanceCount: 0,
    },
    {
      kind: "server problem",
      failure: {
        response: {
          status: 500,
          data: createProblemDetails({ code: "INTERNAL_ERROR", requestId: "req-contract-unknown", outcome: "UNKNOWN" }),
        },
      },
      message: "요청을 처리하는 중 예상하지 못한 문제가 발생했어요.",
      guidanceCount: 1,
    },
  ])("shows the expected status guidance after a delete $kind", async ({ failure, message, guidanceCount }) => {
    mockGetDocument.mockResolvedValue(contract);
    mockUseInfiniteContracts.mockReturnValue(listState({
      data: { pages: [{ documents: [contract], total_rows: 1 }] },
      documents: [contract],
      totalRows: 1,
    }));
    mockDeleteDocument.mockRejectedValueOnce(failure);
    const user = userEvent.setup();
    mountPage();

    await user.click(await screen.findByText(contract.document_name));
    await user.click(await screen.findByRole("button", { name: "계약 옵션" }));
    await user.click(screen.getByRole("menuitem", { name: "삭제" }));
    const dialog = await screen.findByRole("dialog", { name: "계약서 삭제" });
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));

    const alert = within(await screen.findByRole("alert"));
    expect(alert.getAllByText(`삭제: ${message}`)).toHaveLength(1);
    expect(alert.queryAllByText("다시 실행하기 전에 작업 상태를 확인해 주세요.")).toHaveLength(guidanceCount);
    expect(alert.getByRole("button", { name: "상태 새로 확인하기" })).toBeEnabled();
  });
});
