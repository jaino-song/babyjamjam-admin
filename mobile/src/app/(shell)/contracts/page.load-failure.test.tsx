import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";

import { useEformsignDocumentEvents } from "@/hooks/useEformsignDocumentEvents";
import type { EformsignDocument } from "@/lib/eformsign/types";

import ContractsPage from "./page";

// Rule S5: a failed load is never shown as 0건 / 없음 / empty. These tests mount the REAL contracts
// page with module mocks for its data hooks and assert what the user sees.

const mockUseInfiniteContracts = jest.fn();
const mockServiceRecordTemplateId = jest.fn();
const mockStatusCounts = jest.fn();
const mockGetDocument = jest.fn();

jest.mock("@/hooks/useInfiniteContracts", () => ({
  CONTRACTS_NEXT_PAGE_SIZE: 6,
  useInfiniteContracts: (...args: unknown[]) => mockUseInfiniteContracts(...args),
}));

jest.mock("@/hooks/useEformsignAuth", () => ({
  useEformsignAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));
jest.mock("@/hooks/useEformsignDocumentEvents", () => ({ useEformsignDocumentEvents: jest.fn() }));
jest.mock("@/hooks/useEformsignDocuments", () => ({
  eformsignQueryKeys: { documents: () => ["eformsign-documents"] },
  useDeleteEformsignDocument: () => ({ isPending: false, mutateAsync: jest.fn() }),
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
jest.mock("@/lib/api/authenticated-fetch", () => ({ openAuthenticatedEventSource: jest.fn() }));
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
    eformsignApi: {
      ...actual.eformsignApi,
      getServiceRecordTemplateId: (...args: unknown[]) => mockServiceRecordTemplateId(...args),
      getStatusCounts: (...args: unknown[]) => mockStatusCounts(...args),
      getDocumentClientNames: () => Promise.resolve([]),
      getLinkConfirmations: jest.fn().mockResolvedValue([]),
      getDocument: (...args: unknown[]) => mockGetDocument(...args),
    },
  };
});

const DC = "mobile_contracts_detail-sheet_stack_list-page_content_list-card";
const COUNTS_KEY = ["eformsign-documents", "status-counts", "branch-1", "maternal-contracts", ""];
const TEMPLATE_KEY = ["eformsign-docs", "service-record-template-id"];

function makeDoc(id: string, name: string): EformsignDocument {
  return {
    id,
    document_number: `NO-${id}`,
    template: { id: "tpl", name: "산모 계약서" },
    document_name: name,
    creator: { id: "c", name: "작성자" },
    created_date: 1_700_000_000_000,
    last_editor: { id: "c", name: "작성자" },
    updated_date: 1_700_000_000_000,
    current_status: { status_type: "060", doc_status: "doc_status" },
    display_status: "signed",
    fields: [],
    next_status: [],
    previous_status: [],
    histories: [],
    recipients: [],
    detail_template_info: [],
  } as unknown as EformsignDocument;
}

const ROWS = [makeDoc("d1", "김가나 계약서"), makeDoc("d2", "이다라 계약서")];
const SIGNALS = ROWS.concat(makeDoc("d3", "x")).map(() => ({
  status_type: "060",
  step_type: null,
  step_name: null,
  step_recipient_types: [],
  display_status: "signed",
}));

interface ListMock {
  refetch: jest.Mock;
  fetchNextPage: jest.Mock;
}

function listState(overrides: Record<string, unknown> = {}): ListMock & Record<string, unknown> {
  return {
    data: undefined,
    documents: [],
    totalRows: 0,
    branchId: "branch-1",
    isLoading: false,
    isSuccess: false,
    isError: false,
    isRefetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    isLoadMoreError: false,
    refetch: jest.fn().mockResolvedValue(undefined),
    fetchNextPage: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as ListMock & Record<string, unknown>;
}

const SUCCESS_ROWS = (): Record<string, unknown> => ({
  data: { pages: [{ documents: ROWS }] },
  documents: ROWS,
  totalRows: 2,
  isSuccess: true,
});
const SUCCESS_EMPTY = (): Record<string, unknown> => ({
  data: { pages: [{ documents: [], total_rows: 0 }] },
  documents: [],
  totalRows: 0,
  isSuccess: true,
});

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
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  // The header count placeholder is on screen for as long as the page is in its loading state.
  await waitFor(() => expect(screen.queryByLabelText("계약서 불러오는 중")).toBeNull());
}

// Let react-query's batched notifications reach the rendered page (without waiting for a loading state to end).
async function flushQueryNotifications() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it("replaces an in-flight first status count read when the document stream catches up", async () => {
  let resolveFirstRead: ((value: { documents: typeof SIGNALS }) => void) | undefined;
  mockUseInfiniteContracts.mockReturnValue(listState(SUCCESS_ROWS()));
  mockStatusCounts.mockImplementationOnce(() => new Promise((resolve) => { resolveFirstRead = resolve; }));
  mountPage();
  await flushQueryNotifications();
  expect(mockStatusCounts).toHaveBeenCalledTimes(1);

  await act(async () => {
    jest.mocked(useEformsignDocumentEvents).mock.lastCall?.[0].onDocsChanged({});
  });
  expect(mockStatusCounts).toHaveBeenCalledTimes(2);

  await act(async () => {
    resolveFirstRead?.({ documents: [] });
  });
  expect(queryClient.getQueryData(COUNTS_KEY)).toEqual({ documents: SIGNALS });
});

it("keeps cached data invalidated when an older inactive document read resolves", async () => {
  const queryKey = ["eformsign-documents", "all"];
  const cached = { documents: ROWS };
  let resolveOldRead: (value: typeof cached) => void = () => undefined;
  const oldRead = new Promise<typeof cached>((resolve) => { resolveOldRead = resolve; });
  queryClient.setQueryData(queryKey, cached);
  const queryFn = jest.fn(() => oldRead);
  const pending = queryClient.fetchQuery({ queryKey, queryFn }).catch(() => undefined);
  expect(queryFn).toHaveBeenCalledTimes(1);
  expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("fetching");

  mockUseInfiniteContracts.mockReturnValue(listState(SUCCESS_ROWS()));
  mountPage();

  await act(async () => {
    jest.mocked(useEformsignDocumentEvents).mock.lastCall?.[0].onDocsChanged({});
    resolveOldRead({ documents: [] });
    await pending;
  });

  expect(queryClient.getQueryData(queryKey)).toEqual(cached);
  expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
  expect(queryFn).toHaveBeenCalledTimes(1);
});

it("refreshes an active document detail once for a matching stream event", async () => {
  const queryKey = ["eformsign-document-detail", ROWS[0].id];
  const queryFn = jest.fn().mockResolvedValue(ROWS[0]);
  queryClient.setQueryData(queryKey, ROWS[0]);
  const observer = new QueryObserver(queryClient, { queryKey, queryFn, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => undefined);

  try {
    mockUseInfiniteContracts.mockReturnValue(listState(SUCCESS_ROWS()));
    mountPage();

    await act(async () => {
      jest.mocked(useEformsignDocumentEvents).mock.lastCall?.[0].onDocsChanged({ documentId: ROWS[0].id });
    });

    expect(queryFn).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
  }
});

async function mountWithCounts(
  list: Record<string, unknown>,
  counts: "ok" | "fail" | "cached-then-fail",
) {
  mockUseInfiniteContracts.mockReturnValue(list);
  if (counts === "ok") {
    mockStatusCounts.mockResolvedValue({ documents: SIGNALS });
  } else if (counts === "fail") {
    mockStatusCounts.mockRejectedValue(new Error("network down"));
  } else {
    queryClient.setQueryData(COUNTS_KEY, { documents: SIGNALS });
    mockStatusCounts.mockRejectedValue(new Error("network down"));
  }
  mountPage();
  await settle();
  if (counts === "cached-then-fail") {
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: COUNTS_KEY }).catch(() => undefined);
    });
    await settle();
  }
}

function listCardPanel(): HTMLElement | null {
  return document.querySelector(`[data-component="${DC}_body_load-error"]`);
}
function staleNotice(): HTMLElement | null {
  return document.querySelector(`[data-component="${DC}_stale-error"]`);
}
function countsNotice(): HTMLElement | null {
  return document.querySelector(`[data-component="${DC}_counts-error"]`);
}
function listRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll(`[data-component="${DC}_body_row"]`));
}
function headerCount(): string {
  return document.querySelector(`[data-component="${DC}_header"] .list-count`)?.textContent ?? "";
}
function pills(): HTMLElement[] {
  return Array.from(document.querySelectorAll(`[data-component="${DC}_filters_pill"]`));
}

beforeEach(() => {
  jest.clearAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockServiceRecordTemplateId.mockResolvedValue({ templateId: "svc-template", templateIds: ["svc-template"] });
  mockStatusCounts.mockResolvedValue({ documents: SIGNALS });
  mockGetDocument.mockImplementation((id: string) => Promise.resolve(makeDoc(id, `상세 ${id}`)));
});

describe("ContractsPage list load failures (S5)", () => {
  it("counts retry pending keeps loaded rows, header and load-more out of loading", async () => {
    await mountWithCounts(listState(SUCCESS_ROWS()), "fail");
    const notice = countsNotice();
    expect(notice).not.toBeNull();
    mockStatusCounts.mockClear();
    mockStatusCounts.mockReturnValue(new Promise(() => undefined));

    fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "다시 시도" }));
    await flushQueryNotifications();

    expect(mockStatusCounts).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(COUNTS_KEY)).toMatchObject({ status: "pending", fetchStatus: "fetching" });
    expect(listRows()).toHaveLength(2);
    expect(screen.getByText("김가나 계약서")).toBeInTheDocument();
    expect(screen.getByText("이다라 계약서")).toBeInTheDocument();
    expect(headerCount()).toBe("2건");
    expect(document.querySelector(".contracts-loading-row")).toBeNull();
    expect(document.querySelector(`[data-component="${DC}_load-more_placeholder"]`)).toBeNull();
    expect(pills()).toHaveLength(8);
    for (const pill of pills()) {
      expect(pill).not.toHaveTextContent(/\b0\b/);
      expect(pill).toHaveAttribute("data-loading", "true");
    }
  });

  it("genuine first document load without rows still shows row skeletons", async () => {
    mockUseInfiniteContracts.mockReturnValue(listState({ isLoading: true }));
    mountPage();
    await flushQueryNotifications();

    expect(listRows()).toHaveLength(0);
    expect(document.querySelector(".contracts-loading-row")).not.toBeNull();
    expect(screen.getByLabelText("계약서 불러오는 중")).toBeInTheDocument();
  });

  it("failed first load with no rows: error panel with 다시 시도, no 없습니다, no 0건, retry refetches once", async () => {
    const list = listState({ isError: true });
    await mountWithCounts(list, "ok");

    const panel = listCardPanel();
    expect(panel).not.toBeNull();
    expect(panel).toHaveAttribute("role", "alert");
    expect(panel).toHaveTextContent("불러오지 못했습니다");
    expect(within(panel as HTMLElement).getByRole("button", { name: "다시 시도" })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("없습니다");
    expect(headerCount()).not.toBe("0건");
    expect(headerCount()).toBe("—");
    expect(staleNotice()).toBeNull();

    fireEvent.click(within(panel as HTMLElement).getByRole("button", { name: "다시 시도" }));
    expect(list.refetch).toHaveBeenCalledTimes(1);
    expect(list.fetchNextPage).not.toHaveBeenCalled();
  });

  it("successful load with rows: rows shown, no alert, real count", async () => {
    await mountWithCounts(listState(SUCCESS_ROWS()), "ok");

    expect(screen.getByText("김가나 계약서")).toBeInTheDocument();
    expect(screen.getByText("이다라 계약서")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(headerCount()).toBe("2건");
  });

  it("successful load with zero rows: the empty text, no alert", async () => {
    await mountWithCounts(listState(SUCCESS_EMPTY()), "ok");

    expect(screen.getByText("등록된 산모 계약서가 없습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(headerCount()).toBe("0건");
  });

  it("failed refetch with cached rows: rows stay AND an inline notice sits above them, retry refetches", async () => {
    const list = listState({ ...SUCCESS_ROWS(), isSuccess: false, isError: true });
    await mountWithCounts(list, "ok");

    expect(screen.getByText("김가나 계약서")).toBeInTheDocument();
    expect(listCardPanel()).toBeNull();
    const notice = staleNotice();
    expect(notice).not.toBeNull();
    expect(notice).toHaveAttribute("role", "alert");
    expect(notice).toHaveTextContent("최신 정보를 불러오지 못했습니다");

    fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "다시 시도" }));
    expect(list.refetch).toHaveBeenCalledTimes(1);
    expect(list.fetchNextPage).not.toHaveBeenCalled();
  });

  it("stale notice retry is disabled while the list refetch is in flight", async () => {
    const list = listState({ ...SUCCESS_ROWS(), isSuccess: false, isError: true, isRefetching: true });
    await mountWithCounts(list, "ok");

    const notice = staleNotice();
    expect(notice).not.toBeNull();
    expect(within(notice as HTMLElement).getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
  });

  it("failed next page: rows stay, notice shown, retry loads the next page once", async () => {
    const list = listState({
      ...SUCCESS_ROWS(),
      isSuccess: false,
      isError: true,
      isLoadMoreError: true,
      hasNextPage: true,
    });
    await mountWithCounts(list, "ok");

    expect(screen.getByText("김가나 계약서")).toBeInTheDocument();
    const notice = staleNotice();
    expect(notice).not.toBeNull();
    expect(notice).toHaveTextContent("최신 정보를 불러오지 못했습니다");

    fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "다시 시도" }));
    expect(list.fetchNextPage).toHaveBeenCalledTimes(1);
    expect(list.refetch).not.toHaveBeenCalled();
  });

  it("failed counts with no earlier counts: pills do not show 0, an inline notice retries the counts query", async () => {
    await mountWithCounts(listState(SUCCESS_ROWS()), "fail");

    const items = pills();
    expect(items).toHaveLength(8);
    for (const pill of items) {
      expect(pill.querySelector(".count")?.textContent).toBe("—");
      expect(pill).not.toHaveTextContent(/\b0\b/);
    }
    const notice = countsNotice();
    expect(notice).not.toBeNull();
    expect(notice).toHaveAttribute("role", "alert");

    mockStatusCounts.mockClear();
    mockStatusCounts.mockResolvedValue({ documents: SIGNALS });
    await act(async () => {
      fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "다시 시도" }));
    });
    await settle();
    expect(mockStatusCounts).toHaveBeenCalledTimes(1);
    expect(countsNotice()).toBeNull();
    expect(pills()[0].querySelector(".count")?.textContent).toBe("3");
  });

  it("failed counts refetch with cached counts: counts stay AND the notice shows", async () => {
    await mountWithCounts(listState(SUCCESS_ROWS()), "cached-then-fail");

    expect(pills()[0].querySelector(".count")?.textContent).toBe("3");
    const notice = countsNotice();
    expect(notice).not.toBeNull();
    expect(notice).toHaveTextContent("최신 건수 정보를 불러오지 못했습니다");
  });

  it("healthy list and counts show no alert and real pill counts", async () => {
    await mountWithCounts(listState(SUCCESS_ROWS()), "ok");

    expect(screen.queryByRole("alert")).toBeNull();
    expect(pills()[0].querySelector(".count")?.textContent).toBe("3");
  });
});

describe("ContractsPage service-record template lookup failure (S5)", () => {
  async function openServiceRecordsWithCachedTemplate(list: Record<string, unknown>) {
    queryClient.setQueryData(TEMPLATE_KEY, { templateId: "svc-template", templateIds: ["svc-template"] });
    mockUseInfiniteContracts.mockReturnValue(list);
    mountPage();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /제공기록지/ }));
    await settle();
  }

  async function failCachedTemplateRefresh() {
    mockServiceRecordTemplateId.mockRejectedValue(new Error("network down"));
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: TEMPLATE_KEY });
    });
    await flushQueryNotifications();
    expect(queryClient.getQueryState(TEMPLATE_KEY)).toMatchObject({ status: "error", fetchStatus: "idle" });
    expect(queryClient.getQueryData(TEMPLATE_KEY)).toBeDefined();
  }

  it("cached template ids + healthy cached rows + failed refresh: one inline notice retries only the template and stays disabled in flight", async () => {
    const list = listState(SUCCESS_ROWS());
    await openServiceRecordsWithCachedTemplate(list);
    await failCachedTemplateRefresh();

    expect(listRows()).toHaveLength(2);
    for (const row of listRows()) expect(row).toHaveTextContent("제공기록지");
    expect(listCardPanel()).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    const notice = staleNotice() as HTMLElement;
    expect(notice).toHaveAttribute("role", "alert");
    expect(notice).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(notice.compareDocumentPosition(listRows()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    mockServiceRecordTemplateId.mockClear();
    mockServiceRecordTemplateId.mockReturnValue(new Promise(() => undefined));
    fireEvent.click(within(notice).getByRole("button", { name: "다시 시도" }));
    await flushQueryNotifications();

    expect(mockServiceRecordTemplateId).toHaveBeenCalledTimes(1);
    expect(list.refetch).not.toHaveBeenCalled();
    expect(list.fetchNextPage).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(TEMPLATE_KEY)).toMatchObject({ status: "error", fetchStatus: "fetching" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(within(staleNotice() as HTMLElement).getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
    expect(listRows()).toHaveLength(2);
  });

  it("cached template refresh notice clears after a successful retry and stays absent on a later background refresh", async () => {
    await openServiceRecordsWithCachedTemplate(listState(SUCCESS_ROWS()));
    await failCachedTemplateRefresh();
    expect(staleNotice()).not.toBeNull();

    mockServiceRecordTemplateId.mockResolvedValue({ templateId: "svc-template", templateIds: ["svc-template"] });
    fireEvent.click(within(staleNotice() as HTMLElement).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(queryClient.getQueryState(TEMPLATE_KEY)?.status).toBe("success"));
    await flushQueryNotifications();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(listRows()).toHaveLength(2);

    mockServiceRecordTemplateId.mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      void queryClient.refetchQueries({ queryKey: TEMPLATE_KEY });
    });
    await flushQueryNotifications();
    expect(queryClient.getQueryState(TEMPLATE_KEY)).toMatchObject({ status: "success", fetchStatus: "fetching" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("successful cached template ids with an ordinary background refresh do not show an alert", async () => {
    await openServiceRecordsWithCachedTemplate(listState(SUCCESS_ROWS()));
    mockServiceRecordTemplateId.mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      void queryClient.refetchQueries({ queryKey: TEMPLATE_KEY });
    });
    await flushQueryNotifications();

    expect(queryClient.getQueryState(TEMPLATE_KEY)).toMatchObject({ status: "success", fetchStatus: "fetching" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(listRows()).toHaveLength(2);
  });

  it("maternal contracts do not show an alert for a failed cached template refresh", async () => {
    queryClient.setQueryData(TEMPLATE_KEY, { templateId: "svc-template", templateIds: ["svc-template"] });
    mockUseInfiniteContracts.mockReturnValue(listState(SUCCESS_ROWS()));
    mountPage();
    await settle();
    await failCachedTemplateRefresh();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(listRows()).toHaveLength(2);
  });

  it("cached template ids + failed template and document refreshes share one notice that retries both", async () => {
    const list = listState({ ...SUCCESS_ROWS(), isSuccess: false, isError: true });
    await openServiceRecordsWithCachedTemplate(list);
    await failCachedTemplateRefresh();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(listRows()).toHaveLength(2);

    mockServiceRecordTemplateId.mockClear();
    fireEvent.click(within(staleNotice() as HTMLElement).getByRole("button", { name: "다시 시도" }));
    await flushQueryNotifications();
    expect(mockServiceRecordTemplateId).toHaveBeenCalledTimes(1);
    expect(list.refetch).toHaveBeenCalledTimes(1);
    expect(list.fetchNextPage).not.toHaveBeenCalled();
  });

  it("failed template lookup without cached ids or counts shows unknown pills, not zero", async () => {
    mockUseInfiniteContracts.mockImplementation((options: { enabled?: boolean }) =>
      options.enabled ? listState(SUCCESS_EMPTY()) : listState(),
    );
    mockServiceRecordTemplateId.mockRejectedValue(new Error("network down"));
    mountPage();
    await settle();
    mockStatusCounts.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /제공기록지/ }));
    await settle();

    expect(listCardPanel()).toHaveTextContent("제공기록지 정보를 불러오지 못했습니다");
    expect(headerCount()).toBe("—");
    expect(countsNotice()).toBeNull();
    expect(mockStatusCounts).not.toHaveBeenCalled();
    expect(pills()).toHaveLength(8);
    for (const pill of pills()) {
      expect(pill.querySelector(".count")?.textContent).toBe("—");
      expect(pill).not.toHaveTextContent(/\b0\b/);
    }
  });

  it("failed template lookup preserves cached service-record counts", async () => {
    queryClient.setQueryData(
      ["eformsign-documents", "status-counts", "branch-1", "service-records", ""],
      { documents: SIGNALS },
    );
    mockUseInfiniteContracts.mockReturnValue(listState(SUCCESS_ROWS()));
    mockServiceRecordTemplateId.mockRejectedValue(new Error("network down"));
    mountPage();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /제공기록지/ }));
    await settle();

    expect(pills()[0].querySelector(".count")?.textContent).toBe("3");
    expect(countsNotice()).toBeNull();
    expect(listRows()).toHaveLength(2);
  });

  it("never shows the list as empty when the 제공기록지 template lookup failed; retry refetches it", async () => {
    // Like the real hook: a disabled query has not run, so it is neither success nor error.
    mockUseInfiniteContracts.mockImplementation((options: { enabled?: boolean }) =>
      options.enabled ? listState(SUCCESS_EMPTY()) : listState(),
    );
    mockServiceRecordTemplateId.mockRejectedValue(new Error("network down"));
    mountPage();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /제공기록지/ }));
    await settle();

    const panel = listCardPanel();
    expect(panel).not.toBeNull();
    expect(document.body.textContent).not.toContain("없습니다");
    expect(headerCount()).not.toBe("0건");

    mockServiceRecordTemplateId.mockClear();
    mockServiceRecordTemplateId.mockResolvedValue({ templateId: "svc-template", templateIds: ["svc-template"] });
    await act(async () => {
      fireEvent.click(within(panel as HTMLElement).getByRole("button", { name: "다시 시도" }));
    });
    await settle();
    expect(mockServiceRecordTemplateId).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(TEMPLATE_KEY)).toBeDefined();
  });

  async function openServiceRecordsWithFailedTemplate(list: Record<string, unknown>) {
    mockUseInfiniteContracts.mockReturnValue(list);
    mockServiceRecordTemplateId.mockRejectedValue(new Error("network down"));
    mountPage();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /제공기록지/ }));
    await settle();
  }

  it("cached rows + failed list refetch + failed template lookup: rows stay, one inline notice, retry re-runs both", async () => {
    const list = listState({ ...SUCCESS_ROWS(), isSuccess: false, isError: true });
    await openServiceRecordsWithFailedTemplate(list);

    expect(listRows()).toHaveLength(2);
    expect(listCardPanel()).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    const notice = staleNotice();
    expect(notice).not.toBeNull();
    expect(notice).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(headerCount()).toBe("2건");

    mockServiceRecordTemplateId.mockClear();
    await act(async () => {
      fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "다시 시도" }));
    });
    expect(mockServiceRecordTemplateId).toHaveBeenCalledTimes(1);
    expect(list.refetch).toHaveBeenCalledTimes(1);
  });

  it("cached rows + failed template lookup only: rows stay, retry re-runs only the template lookup and is disabled while in flight", async () => {
    const list = listState(SUCCESS_ROWS());
    await openServiceRecordsWithFailedTemplate(list);

    expect(listRows()).toHaveLength(2);
    expect(listCardPanel()).toBeNull();
    const notice = staleNotice();
    expect(notice).not.toBeNull();
    expect(notice).toHaveAttribute("role", "alert");
    expect(headerCount()).toBe("2건");

    mockServiceRecordTemplateId.mockClear();
    mockServiceRecordTemplateId.mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "다시 시도" }));
    });
    expect(mockServiceRecordTemplateId).toHaveBeenCalledTimes(1);
    expect(list.refetch).not.toHaveBeenCalled();
    await flushQueryNotifications();
    expect(listRows()).toHaveLength(2);
    expect(
      within(staleNotice() as HTMLElement).getByRole("button", { name: "다시 시도 중" }),
    ).toBeDisabled();
  });

  it("cached rows + template lookup still pending: rows stay instead of the loading skeleton", async () => {
    mockServiceRecordTemplateId.mockReturnValue(new Promise(() => undefined));
    mockUseInfiniteContracts.mockReturnValue(listState(SUCCESS_ROWS()));
    mountPage();
    await settle();

    expect(listRows()).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(headerCount()).toBe("2건");
  });

  it("cached rows + template lookup pending + no counts yet: rows stay and the pills are skeletons, never 0", async () => {
    mockServiceRecordTemplateId.mockReturnValue(new Promise(() => undefined));
    mockUseInfiniteContracts.mockReturnValue(listState(SUCCESS_ROWS()));
    mountPage();
    await settle();
    // The 제공기록지 section's counts query stays idle until the template lookup resolves.
    fireEvent.click(screen.getByRole("button", { name: /제공기록지/ }));
    await flushQueryNotifications();

    expect(listRows()).toHaveLength(2);
    expect(headerCount()).toBe("2건");
    expect(screen.queryByRole("alert")).toBeNull();
    const items = pills();
    expect(items).toHaveLength(8);
    for (const pill of items) {
      expect(pill).toHaveAttribute("data-loading", "true");
      expect(pill.querySelector(".count")).toBeNull();
    }
  });

  it("no cached rows + failed template lookup: the panel error stays, retry re-runs the template lookup and is disabled while in flight", async () => {
    // Like the real hook: the maternal list loaded (empty); the disabled 제공기록지 query has not run.
    const list = listState();
    mockUseInfiniteContracts.mockImplementation((options: { enabled?: boolean }) =>
      options.enabled ? listState(SUCCESS_EMPTY()) : list,
    );
    mockServiceRecordTemplateId.mockRejectedValue(new Error("network down"));
    mountPage();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /제공기록지/ }));
    await settle();

    const panel = listCardPanel();
    expect(panel).not.toBeNull();
    expect(staleNotice()).toBeNull();
    expect(headerCount()).toBe("—");

    mockServiceRecordTemplateId.mockClear();
    mockServiceRecordTemplateId.mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      fireEvent.click(within(panel as HTMLElement).getByRole("button", { name: "다시 시도" }));
    });
    expect(mockServiceRecordTemplateId).toHaveBeenCalledTimes(1);
    expect(list.refetch).not.toHaveBeenCalled();
    await flushQueryNotifications();
    expect(
      within(listCardPanel() as HTMLElement).getByRole("button", { name: "다시 시도 중" }),
    ).toBeDisabled();
  });
});
