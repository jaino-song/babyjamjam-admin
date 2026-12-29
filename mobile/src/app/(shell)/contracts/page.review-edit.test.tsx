import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { useEformsignDocumentEvents } from "@/hooks/useEformsignDocumentEvents";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { eformsignApi } from "@/services/api";

import ContractsPage from "./page";

// 문서 수정 on the contract detail screen: who sees it, how the action area lays out, and what a save refreshes.

const mockUseInfiniteContracts = jest.fn();
const mockServiceRecordTemplateId = jest.fn();
const mockStatusCounts = jest.fn();
const mockGetDocument = jest.fn();
const mockAuthUser = jest.fn();
const mockReadValues = jest.fn();
const mockSaveValues = jest.fn();
const mockToast = jest.fn();
const mockReceiptSendable = jest.fn();
const mockOpenEventSource = jest.fn();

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
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => mockAuthUser() }));
jest.mock("@/lib/eformsign/status-codes", () => {
  const actual = jest.requireActual("@/lib/eformsign/status-codes");
  return { ...actual, isReceiptSendableOnCalendar: (params: unknown) => mockReceiptSendable(params) };
});
jest.mock("@/hooks/useVoucherData", () => ({ useAllVoucherPriceInfos: () => ({ data: [] }) }));
jest.mock("@/hooks/useContractClientRegistration", () => ({
  useContractClientRegistration: () => ({
    handleOpenClientFromContract: jest.fn(),
    isClientRegistrationPending: false,
  }),
}));
jest.mock("@/lib/messages/logs", () => ({ fetchAllMessageLogs: () => Promise.resolve([]) }));
jest.mock("@/lib/api/authenticated-fetch", () => ({
  openAuthenticatedEventSource: (...args: unknown[]) => mockOpenEventSource(...args),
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
    eformsignApi: {
      ...actual.eformsignApi,
      getServiceRecordTemplateId: (...args: unknown[]) => mockServiceRecordTemplateId(...args),
      getStatusCounts: (...args: unknown[]) => mockStatusCounts(...args),
      getDocumentClientNames: () => Promise.resolve([]),
      getLinkConfirmations: jest.fn().mockResolvedValue([]),
      getDocument: (...args: unknown[]) => mockGetDocument(...args),
      getContractReviewEdit: (...args: unknown[]) => mockReadValues(...args),
      saveContractReviewEdit: (...args: unknown[]) => mockSaveValues(...args),
    },
  };
});

const LIST = "mobile_contracts_detail-sheet_stack_list-page_content_list-card";
const ACTIONS = "mobile_contracts_detail-sheet_stack_detail-page_actions";
const EDIT = `${ACTIONS}_edit`;
const SHEET = "mobile_contracts_review-edit_sheet";

interface DocOptions {
  statusType?: string;
  stepType?: string;
  stepName?: string;
  displayStatus?: string;
  voidedAt?: string;
  templateName?: string;
}

function reviewDoc({
  statusType = "070",
  stepType = "06",
  stepName = "제공기관 확인",
  displayStatus = "review",
  voidedAt,
  templateName = "산모 계약서",
}: DocOptions = {}): EformsignDocument {
  return {
    id: "d1",
    document_number: "NO-d1",
    template: { id: "tpl", name: templateName },
    document_name: "김가나 계약서",
    creator: { id: "c", name: "작성자" },
    created_date: 1_700_000_000_000,
    last_editor: { id: "c", name: "작성자" },
    updated_date: 1_700_000_000_000,
    current_status: { status_type: statusType, step_type: stepType, step_name: stepName, doc_status: "doc_status" },
    display_status: displayStatus,
    voided_at: voidedAt ?? null,
    contract_end_date: "2026-12-30",
    fields: [],
    next_status: [],
    previous_status: [],
    histories: [],
    recipients: [],
    detail_template_info: [],
  } as unknown as EformsignDocument;
}

let queryClient: QueryClient;

async function tick() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function byDataComponent(value: string): HTMLElement | null {
  return document.querySelector(`[data-component="${value}"]`);
}

async function openDetail(options: DocOptions = {}) {
  const doc = reviewDoc(options);
  mockUseInfiniteContracts.mockReturnValue({
    data: { pages: [{ documents: [doc] }] },
    documents: [doc],
    totalRows: 1,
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
  });
  mockGetDocument.mockResolvedValue(doc);
  render(
    <QueryClientProvider client={queryClient}>
      <ContractsPage />
    </QueryClientProvider>,
  );
  await tick();
  fireEvent.click(byDataComponent(`${LIST}_body_row`)!);
  await tick();
  expect(byDataComponent("mobile_contracts_detail-sheet_stack_detail-page_actions")).not.toBeNull();
}

function actionLabels(): string[] {
  return Array.from(byDataComponent(ACTIONS)!.querySelectorAll(".btn")).map((button) => button.textContent ?? "");
}

beforeEach(() => {
  jest.clearAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockServiceRecordTemplateId.mockResolvedValue({ templateId: "svc-template", templateIds: ["svc-template"] });
  mockStatusCounts.mockResolvedValue({ documents: [] });
  mockAuthUser.mockReturnValue({ data: { branchRole: "manager" } });
  mockReceiptSendable.mockReturnValue(true);
  mockReadValues.mockResolvedValue({ revision: 3, values: { provider1Name: "이전이름" } });
  mockSaveValues.mockResolvedValue({ ok: true });
});

describe("문서 수정 button", () => {
  it.each([
    ["the reviewer request (070)", {}],
    ["a temp-saved reviewer step (001 at step 06)", { statusType: "001" }],
  ])("shows on %s", async (_label, options) => {
    await openDetail(options);

    expect(byDataComponent(EDIT)).toHaveTextContent("문서 수정");
    expect(byDataComponent(EDIT)).toHaveClass("btn-secondary");
    expect(byDataComponent(EDIT)).toBeEnabled();
  });

  it.each([
    ["서명 대기", { statusType: "060", stepType: "05", stepName: "고객 서명", displayStatus: "pending" }],
    ["서명 완료", { displayStatus: "signed" }],
    ["계약 완료", { statusType: "003", displayStatus: "completed" }],
    ["반려됨", { statusType: "071", displayStatus: "rejected_by_reviewer" }],
    ["a voided document", { displayStatus: "voided", voidedAt: "2026-12-20T00:00:00Z" }],
    ["a voided_at that the label has not caught up with", { voidedAt: "2026-12-20T00:00:00Z" }],
    ["a step the server does not edit (060 at step 06)", { statusType: "060" }],
    ["a step the server does not edit (001 without step 06)", { statusType: "001", stepType: "05", stepName: "관리자 확인" }],
    ["a service record", { templateName: "서비스 제공기록지" }],
  ])("is hidden for %s", async (_label, options) => {
    await openDetail(options);

    expect(byDataComponent(EDIT)).toBeNull();
  });

  it.each([
    ["admin", { data: { branchRole: "admin" } }, true],
    ["global owner", { data: { role: "owner" } }, true],
    ["staff", { data: { branchRole: "staff" } }, false],
    ["a role that is still loading", { data: { branchRole: "manager" }, isLoading: true }, false],
    ["a failed role read", { data: { branchRole: "manager" }, isError: true }, false],
  ])("follows the branch role: %s", async (_label, auth, shown) => {
    mockAuthUser.mockReturnValue(auth);

    await openDetail();

    expect(Boolean(byDataComponent(EDIT))).toBe(shown);
  });

  it("is hidden while the PDF preview is open", async () => {
    await openDetail();

    fireEvent.click(byDataComponent(`${ACTIONS}_preview`)!);
    await tick();

    expect(byDataComponent(EDIT)).toBeNull();
    expect(byDataComponent(`${ACTIONS}_sign`)).not.toBeNull();
  });

  // The layout itself is in redesign.css; the last test of this group pins those rules.
  it("marks the area for the wrapping layout with four actions, in order", async () => {
    await openDetail();

    expect(actionLabels()).toEqual(["미리보기", "문서 수정", "영수증 문자 발송", "검토하기"]);
    expect(byDataComponent(ACTIONS)).toHaveClass("detail-actions-with-edit");
  });

  it("does the same with three actions", async () => {
    mockReceiptSendable.mockReturnValue(false);

    await openDetail();

    expect(actionLabels()).toEqual(["미리보기", "문서 수정", "검토하기"]);
    expect(byDataComponent(ACTIONS)).toHaveClass("detail-actions-with-edit");
  });

  it("leaves the layout alone without the edit action", async () => {
    mockAuthUser.mockReturnValue({ data: { branchRole: "staff" } });

    await openDetail();

    expect(byDataComponent(ACTIONS)).not.toHaveClass("detail-actions-with-edit");
  });

  it("wraps without cutting labels, and puts exactly four two by two", () => {
    const css = readFileSync(join(process.cwd(), "src/components/app/mobile-redesign/redesign.css"), "utf8");
    const rule = (selector: string) => css.slice(css.indexOf(selector)).split("}")[0];

    expect(rule(".detail-actions.detail-actions-with-edit:not(.action-row)")).toContain("flex-wrap: wrap;");
    expect(rule(".detail-actions.detail-actions-with-edit > .btn {")).toContain("white-space: nowrap;");
    expect(rule(".detail-actions.detail-actions-with-edit > .btn:first-child:nth-last-child(4),"))
      .toContain("flex: 1 1 calc(50% - 4px);");
  });

  it("is not available while completion of the same document is running", async () => {
    await openDetail();
    const finalize = jest.spyOn(eformsignApi, "finalizeHeadless").mockReturnValue(new Promise(() => undefined));
    mockOpenEventSource.mockResolvedValue({ addEventListener: jest.fn(), close: jest.fn() });

    fireEvent.click(byDataComponent(`${ACTIONS}_sign`)!);
    await tick();
    fireEvent.change(byDataComponent("mobile_contracts_finalize-dialog_end-date-field_input")!, {
      target: { value: "261230" },
    });
    await tick();
    fireEvent.click(byDataComponent("mobile_contracts_finalize-dialog_confirm-button")!);
    await tick();

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(byDataComponent(EDIT)).toBeDisabled();
  });

  // The server's lock and its live status check protect whatever is still unsettled.
  it("is available again when a completion ended without finishing", async () => {
    await openDetail();
    const finalize = jest.spyOn(eformsignApi, "finalizeHeadless").mockRejectedValue(new Error("socket hang up"));
    mockOpenEventSource.mockResolvedValue({ addEventListener: jest.fn(), close: jest.fn() });

    fireEvent.click(byDataComponent(`${ACTIONS}_sign`)!);
    await tick();
    fireEvent.change(byDataComponent("mobile_contracts_finalize-dialog_end-date-field_input")!, {
      target: { value: "261230" },
    });
    await tick();
    fireEvent.click(byDataComponent("mobile_contracts_finalize-dialog_confirm-button")!);
    await tick();

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(byDataComponent(EDIT)).toBeEnabled();
  });
});

describe("a completion date typed before an edit", () => {
  const DATE_INPUT = "mobile_contracts_finalize-dialog_end-date-field_input";

  async function typeAndCancel(value: string): Promise<string> {
    fireEvent.click(byDataComponent(`${ACTIONS}_sign`)!);
    await tick();
    const prefill = (byDataComponent(DATE_INPUT) as HTMLInputElement).value;
    fireEvent.change(byDataComponent(DATE_INPUT)!, { target: { value } });
    await tick();
    fireEvent.click(byDataComponent("mobile_contracts_finalize-dialog_cancel-button")!);
    await tick();
    return prefill;
  }

  async function saveEdit(label: string, value: string) {
    fireEvent.click(byDataComponent(EDIT)!);
    await tick();
    fireEvent.change(await screen.findByLabelText(label), { target: { value } });
    fireEvent.click(byDataComponent(`${SHEET}_footer_save`)!);
    await tick();
  }

  async function reopenedValue(): Promise<string> {
    fireEvent.click(byDataComponent(`${ACTIONS}_sign`)!);
    await tick();
    return (byDataComponent(DATE_INPUT) as HTMLInputElement).value;
  }

  beforeEach(() => {
    mockReadValues.mockResolvedValue({
      revision: 3,
      values: { provider1Name: "이전이름", contractEndDate: "2026-12-30" },
    });
  });

  it("is dropped when the edit changed the contract end date", async () => {
    await openDetail();
    const prefill = await typeAndCancel("270105");

    await saveEdit("계약 종료일", "2026-12-31");

    expect(mockSaveValues).toHaveBeenCalledWith("d1", { revision: 3, changes: { contractEndDate: "2026-12-31" } });
    expect(await reopenedValue()).toBe(prefill);
  });

  it("is kept when the edit changed something else", async () => {
    await openDetail();
    await typeAndCancel("270105");

    await saveEdit("제공인력 1 성명", "새이름");

    expect(await reopenedValue()).toBe("270105");
  });

  it("is kept when the end date edit was not saved", async () => {
    mockSaveValues.mockRejectedValue(new Error("socket hang up"));
    await openDetail();
    await typeAndCancel("270105");

    await saveEdit("계약 종료일", "2026-12-31");
    fireEvent.click(byDataComponent(`${SHEET}_footer_cancel`)!);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });

    expect(await reopenedValue()).toBe("270105");
  });
});

describe("saving from the contract detail", () => {
  async function editProviderName() {
    await openDetail();
    fireEvent.click(byDataComponent(EDIT)!);
    await tick();
    fireEvent.change(await screen.findByLabelText("제공인력 1 성명"), { target: { value: "새이름" } });
  }

  const save = () => fireEvent.click(byDataComponent(`${SHEET}_footer_save`)!);

  function invalidatedKeys(spy: jest.SpyInstance): unknown[] {
    return spy.mock.calls.map(([filters]) => (filters as { queryKey: unknown }).queryKey);
  }

  const EXPECTED_KEYS = [
    ["eformsign-documents"],
    ["eformsign-doc-client-names"],
    ["eformsign-document-detail", "d1"],
    ["eformsign-document-details"],
  ];

  it("opens the sheet for this document and closes it after a save, refreshing what shows it", async () => {
    await editProviderName();
    expect(mockReadValues).toHaveBeenCalledWith("d1");
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const reads = mockGetDocument.mock.calls.length;

    save();
    await tick();

    expect(mockSaveValues).toHaveBeenCalledWith("d1", { revision: 3, changes: { provider1Name: "새이름" } });
    expect(byDataComponent(SHEET)).toBeNull();
    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining(EXPECTED_KEYS));
    expect(mockGetDocument.mock.calls.length).toBeGreaterThan(reads);
    expect(mockToast).toHaveBeenCalledWith({ variant: "success", description: "문서를 수정했습니다." });
  });

  it("refreshes the same after an uncertain result and keeps the sheet with the typed value", async () => {
    mockSaveValues.mockRejectedValue(new Error("timeout"));
    await editProviderName();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");

    save();
    await tick();

    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining(EXPECTED_KEYS));
    expect(screen.getByLabelText("제공인력 1 성명")).toHaveValue("새이름");
    expect(byDataComponent(`${SHEET}_body_form_reload`)).not.toBeNull();
  });

  it("keeps the sheet open when the role query refetches", async () => {
    await editProviderName();
    mockAuthUser.mockReturnValue({ data: { branchRole: "manager" }, isFetching: true });

    await act(async () => {
      jest.mocked(useEformsignDocumentEvents).mock.lastCall?.[0].onDocsChanged({});
    });
    await tick();

    expect(screen.getByLabelText("제공인력 1 성명")).toHaveValue("새이름");
  });
});
