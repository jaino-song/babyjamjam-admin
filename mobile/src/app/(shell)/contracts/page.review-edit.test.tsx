import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { useEformsignDocumentEvents } from "@/hooks/useEformsignDocumentEvents";
import type { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { eformsignApi, settingsApi } from "@/services/api";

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
const mockDeleteDocument = jest.fn();
const mockSendReceiptLink = jest.fn();
const mockUseBackClosesLayer = jest.fn<void, Parameters<typeof useBackClosesLayer>>();

jest.mock("@/hooks/use-back-closes-layer", () => ({
  useBackClosesLayer: (...args: Parameters<typeof useBackClosesLayer>) => mockUseBackClosesLayer(...args),
}));

jest.mock("@/components/app/mobile-redesign/ContractAutomationsPanel", () => ({
  ContractAutomationsPanel: ({ "data-component": dataComponent, onEdit }: {
    "data-component": string;
    onEdit: () => void;
  }) => (
    <button type="button" data-component={dataComponent} onClick={onEdit}>
      계약 종료일 자동 완료
    </button>
  ),
}));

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
      sendReceiptLink: (...args: unknown[]) => mockSendReceiptLink(...args),
    },
  };
});

const LIST = "mobile_contracts_detail-sheet_stack_list-page_content_list-card";
const ACTIONS = "mobile_contracts_detail-sheet_stack_detail-page_actions";
const EDIT = `${ACTIONS}_edit`;
const PANE = "mobile_contracts_detail-sheet_stack_detail-page_edit";
const HEADER = "mobile_contracts_detail-sheet_stack_detail-page_header";
const SLIDE = "mobile_contracts_detail-sheet_stack_detail-page_slide_stage";

interface DocOptions {
  statusType?: string;
  stepType?: string;
  stepName?: string;
  displayStatus?: string;
  voidedAt?: string;
  templateId?: string;
  templateName?: string;
  customerName?: string;
}

function reviewDoc({
  statusType = "070",
  stepType = "06",
  stepName = "제공기관 확인",
  displayStatus = "review",
  voidedAt,
  templateId = "tpl",
  templateName = "산모 계약서",
  customerName,
}: DocOptions = {}): EformsignDocument {
  return {
    id: "d1",
    document_number: "NO-d1",
    template: { id: templateId, name: templateName },
    document_name: "김가나 계약서",
    creator: { id: "c", name: "작성자" },
    created_date: 1_700_000_000_000,
    last_editor: { id: "c", name: "작성자" },
    updated_date: 1_700_000_000_000,
    current_status: { status_type: statusType, step_type: stepType, step_name: stepName, doc_status: "doc_status" },
    display_status: displayStatus,
    voided_at: voidedAt ?? null,
    contract_end_date: "2026-12-30",
    fields: customerName ? [{ id: "고객명", value: customerName }] : [],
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

function renderContracts(options: DocOptions, additionalDocuments: EformsignDocument[] = []) {
  const doc = reviewDoc(options);
  const documents = [doc, ...additionalDocuments];
  mockUseInfiniteContracts.mockReturnValue({
    data: { pages: [{ documents }] },
    documents,
    totalRows: documents.length,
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
  mockGetDocument.mockImplementation(async (id: string) => documents.find((item) => item.id === id) ?? doc);
  render(
    <QueryClientProvider client={queryClient}>
      <ContractsPage />
    </QueryClientProvider>,
  );
}

async function openDetail(options: DocOptions = {}) {
  renderContracts(options);
  await tick();
  fireEvent.click(byDataComponent(`${LIST}_body_row`)!);
  await tick();
  expect(byDataComponent("mobile_contracts_detail-sheet_stack_detail-page_actions")).not.toBeNull();
}

const listPane = () => byDataComponent(`${SLIDE}_list-pane`)!;
const editPane = () => byDataComponent(`${SLIDE}_detail-pane`)!;

function expectEditView(open: boolean) {
  const [shown, hidden] = open ? [editPane(), listPane()] : [listPane(), editPane()];
  expect(shown).not.toHaveAttribute("inert");
  expect(shown).not.toHaveAttribute("aria-hidden", "true");
  expect(hidden).toHaveAttribute("inert");
  expect(hidden).toHaveAttribute("aria-hidden", "true");
}

async function openEditView() {
  fireEvent.click(byDataComponent(EDIT)!);
  await tick();
  await screen.findByLabelText("제공인력 1 성명");
}

const providerInput = () => screen.getByLabelText("제공인력 1 성명") as HTMLInputElement;
const sheetClose = () => byDataComponent(`${HEADER}_close`)!;
const headerBack = () => byDataComponent(`${HEADER}_back`)!;
/** What Tab can reach in the sheet, in order. */
const sheetTabOrder = () => Array.from(screen.getByRole("dialog").querySelectorAll<HTMLElement>("button, input"))
  .filter((element) => !element.matches(":disabled") && !element.closest("[inert]"));
const sheetIsOpen = () => byDataComponent("mobile_contracts_detail-sheet_stack")!.classList.contains("show-detail");

/** Past the slide, when the view that left is dropped. */
async function finishSlide() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
}

function actionLabels(): string[] {
  return Array.from(byDataComponent(ACTIONS)!.querySelectorAll(".btn")).map((button) => button.textContent ?? "");
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUseBackClosesLayer.mockReset();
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

describe("browser Back in contracts", () => {
  function expectLayer(name: string, open: boolean, closeDisabled?: boolean) {
    const call = mockUseBackClosesLayer.mock.calls.findLast(([, close]) => close.name === name);
    if (!call) throw new Error(`No Back hook call for ${name}`);
    expect(call).toEqual(closeDisabled === undefined
      ? [open, expect.any(Function)]
      : [open, expect.any(Function), { closeDisabled }]);
    return call[1];
  }

  it("closes the detail sheet and returns to the list", async () => {
    renderContracts({});
    expectLayer("closeDetailSheet", false, false);
    const row = byDataComponent(`${LIST}_body_row`)!;
    fireEvent.click(row);
    const close = expectLayer("closeDetailSheet", true, false);

    act(close);

    expectLayer("closeDetailSheet", false, false);
    expect(sheetIsOpen()).toBe(false);
    expect(row).toBeVisible();
  });

  it("closes the automation editor sheet and returns to the automation list", async () => {
    const policies = jest.spyOn(settingsApi, "getContractAutomationPolicies").mockResolvedValue({
      autoFinalize: { enabled: true, graceDays: 1, maxAttempts: 3 },
    });
    try {
      renderContracts({});
      expectLayer("closeDetailSheet", false, false);
      fireEvent.click(screen.getByRole("button", { name: "자동화" }));
      const row = screen.getByRole("button", { name: "계약 종료일 자동 완료" });
      fireEvent.click(row);
      expect(await screen.findByLabelText("실행 시점")).toBeVisible();
      const close = expectLayer("closeDetailSheet", true, false);

      act(close);

      expectLayer("closeDetailSheet", false, false);
      expect(sheetIsOpen()).toBe(false);
      expect(screen.queryByLabelText("실행 시점")).not.toBeInTheDocument();
      expect(row).toBeVisible();
    } finally {
      policies.mockRestore();
    }
  });

  it("closes only the values editor and holds both layers while saving", async () => {
    mockSaveValues.mockReturnValueOnce(new Promise(() => undefined));
    await openDetail();
    expectLayer("closeValuesEditor", false, false);
    await openEditView();
    const close = expectLayer("closeValuesEditor", true, false);

    act(close);

    expectLayer("closeValuesEditor", false, false);
    expectEditView(false);
    expect(sheetIsOpen()).toBe(true);

    await openEditView();
    fireEvent.change(providerInput(), { target: { value: "새이름" } });
    fireEvent.click(byDataComponent(`${PANE}_footer_save`)!);
    await tick();

    expectLayer("closeValuesEditor", true, true);
    expectLayer("closeDetailSheet", true, true);
    expect(headerBack()).toBeDisabled();
    expect(sheetClose()).toBeDisabled();
  });

  it("closes only the PDF preview", async () => {
    await openDetail();
    expectLayer("closePreview", false);
    fireEvent.click(byDataComponent(`${ACTIONS}_preview`)!);
    const close = expectLayer("closePreview", true);
    expect(screen.getByRole("region", { name: "계약서 PDF 미리보기" })).toBeVisible();

    act(close);

    expectLayer("closePreview", false);
    expect(screen.queryByRole("region", { name: "계약서 PDF 미리보기" })).not.toBeInTheDocument();
    expect(sheetIsOpen()).toBe(true);
  });

  it("closes only the delete confirmation and holds it while deleting", async () => {
    mockDeleteDocument.mockReturnValueOnce(new Promise(() => undefined));
    await openDetail();
    expectLayer("cancelDeleteDocument", false, false);
    const user = userEvent.setup();
    const openDelete = async () => {
      await user.click(screen.getByRole("button", { name: "계약 옵션" }));
      await user.click(screen.getByRole("menuitem", { name: "삭제" }));
      return screen.findByRole("dialog", { name: "계약서 삭제" });
    };
    await openDelete();
    const close = expectLayer("cancelDeleteDocument", true, false);

    act(close);

    expectLayer("cancelDeleteDocument", false, false);
    expect(screen.queryByRole("dialog", { name: "계약서 삭제" })).not.toBeInTheDocument();
    expect(sheetIsOpen()).toBe(true);

    const confirmation = await openDelete();
    fireEvent.click(within(confirmation).getByRole("button", { name: "삭제" }));
    expectLayer("cancelDeleteDocument", true, true);
    expect(within(confirmation).getByRole("button", { name: "취소" })).toBeDisabled();
  });

  it.each([
    ["최종 확인", "closeFinalizeDialog", "산모 계약서"],
    ["완료할까요?", "cancelServiceRecordFinalize", "제공기록지"],
  ])("closes only the %s confirmation", async (title, callback, templateName) => {
    await openDetail({ templateName });
    expectLayer(callback, false, false);
    fireEvent.click(byDataComponent(`${ACTIONS}_sign`)!);
    const close = expectLayer(callback, true, false);
    expect(screen.getByRole("dialog", { name: title })).toBeVisible();

    act(close);

    expectLayer(callback, false, false);
    expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
    expect(sheetIsOpen()).toBe(true);
  });

  it.each([
    {
      title: "최종 확인",
      callback: "closeFinalizeDialog",
      templateName: "산모 계약서",
      templateId: "tpl",
      dateInput: "261230",
      endDate: "2026-12-30",
    },
    {
      title: "완료할까요?",
      callback: "cancelServiceRecordFinalize",
      templateName: "제공기록지",
      templateId: "svc-template",
      dateInput: undefined,
      endDate: undefined,
    },
  ])("holds the $title confirmation while another document's finalize fallback is pending", async ({
    title, callback, templateName, templateId, dateInput, endDate,
  }) => {
    let rejectFallback!: (error: Error) => void;
    const fallback = new Promise<never>((_resolve, reject) => { rejectFallback = reject; });
    const finalize = jest.spyOn(eformsignApi, "finalizeHeadless").mockResolvedValueOnce({
      ok: false, fallbackHint: "iframe", durationMs: 1,
    });
    const generate = jest.spyOn(eformsignApi, "generateStaffDocument").mockReturnValueOnce(fallback);
    mockOpenEventSource.mockResolvedValueOnce({ addEventListener: jest.fn(), close: jest.fn() });
    try {
      renderContracts({ templateName, templateId, customerName: "김가나" }, [{
        ...reviewDoc({ templateName, templateId, customerName: "이나다" }),
        id: "d2",
        document_number: "NO-d2",
        document_name: `이나다 ${templateName}`,
      }]);
      fireEvent.click(screen.getByRole("button", { name: templateName }));
      fireEvent.click(await screen.findByRole("button", { name: /김가나/ }));
      fireEvent.click(byDataComponent(`${ACTIONS}_sign`)!);
      const initialConfirm = within(screen.getByRole("dialog", { name: title }));
      expectLayer(callback, true, false);
      if (dateInput) {
        fireEvent.change(initialConfirm.getByLabelText("서비스 종료일"), { target: { value: dateInput } });
      }
      fireEvent.click(initialConfirm.getByRole("button", { name: "완료" }));
      expect(screen.getByRole("heading", { name: "최종 확인 처리 중" })).toBeVisible();
      await tick();
      expect(generate).toHaveBeenCalledWith("d1", endDate);
      expect(screen.queryByRole("heading", { name: "최종 확인 처리 중" })).not.toBeInTheDocument();

      fireEvent.click(sheetClose());
      fireEvent.click(await screen.findByRole("button", { name: /이나다/ }));
      fireEvent.click(byDataComponent(`${ACTIONS}_sign`)!);
      const confirmation = within(screen.getByRole("dialog", { name: title }));
      expectLayer(callback, true, true);
      expect(confirmation.getByRole("button", { name: "취소" })).toBeDisabled();

      await act(async () => { rejectFallback(new Error("socket hang up")); });

      expectLayer(callback, true, false);
      expect(confirmation.getByRole("button", { name: "취소" })).toBeEnabled();
    } finally {
      finalize.mockRestore();
      generate.mockRestore();
    }
  });

  it("closes only the receipt confirmation and holds it while sending", async () => {
    mockSendReceiptLink.mockReturnValueOnce(new Promise(() => undefined));
    await openDetail();
    const title = "서비스 종료 안내 문자를 보낼까요?";
    expectLayer("closeReceiptSendConfirm", false, false);
    fireEvent.click(screen.getByRole("button", { name: "영수증 문자 발송" }));
    const close = expectLayer("closeReceiptSendConfirm", true, false);
    expect(screen.getByRole("dialog", { name: title })).toBeVisible();

    act(close);

    expectLayer("closeReceiptSendConfirm", false, false);
    expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
    expect(sheetIsOpen()).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "영수증 문자 발송" }));
    const confirmation = screen.getByRole("dialog", { name: title });
    fireEvent.click(within(confirmation).getByRole("button", { name: "발송하기" }));
    expectLayer("closeReceiptSendConfirm", true, true);
    expect(within(confirmation).getByRole("button", { name: "취소" })).toBeDisabled();
  });

  it("takes two Back presses to close the PDF preview and then the detail sheet", async () => {
    const realHook = jest.requireActual<typeof import("@/hooks/use-back-closes-layer")>("@/hooks/use-back-closes-layer");
    const initialState: unknown = window.history.state;
    const pageState = { kept: true };
    const go = jest.spyOn(window.history, "go").mockImplementation(() => undefined);
    const backTo = (state: unknown) => act(() => {
      window.history.replaceState(state, "");
      window.dispatchEvent(new PopStateEvent("popstate", { state }));
    });
    realHook.resetBackClosesLayerForTests();
    mockUseBackClosesLayer.mockImplementation(realHook.useBackClosesLayer);
    window.history.replaceState(pageState, "");

    try {
      await openDetail();
      const sheetState: unknown = window.history.state;
      expect(sheetState).toMatchObject({ ...pageState, __bjjLayer: expect.any(Number) });
      fireEvent.click(byDataComponent(`${ACTIONS}_preview`)!);
      expect(screen.getByRole("region", { name: "계약서 PDF 미리보기" })).toBeVisible();
      expect(window.history.state).not.toEqual(sheetState);

      backTo(sheetState);
      expect(screen.queryByRole("region", { name: "계약서 PDF 미리보기" })).not.toBeInTheDocument();
      expect(sheetIsOpen()).toBe(true);

      backTo(pageState);
      expect(sheetIsOpen()).toBe(false);
      expect(byDataComponent(`${LIST}_body_row`)).toBeVisible();
      expect(go).not.toHaveBeenCalled();
    } finally {
      cleanup();
      realHook.resetBackClosesLayerForTests();
      window.history.replaceState(initialState, "");
      go.mockRestore();
    }
  });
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
    fireEvent.click(byDataComponent(`${PANE}_footer_save`)!);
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
    fireEvent.click(byDataComponent(`${PANE}_footer_cancel`)!);
    await finishSlide();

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

  const save = () => fireEvent.click(byDataComponent(`${PANE}_footer_save`)!);

  function invalidatedKeys(spy: jest.SpyInstance): unknown[] {
    return spy.mock.calls.map(([filters]) => (filters as { queryKey: unknown }).queryKey);
  }

  const EXPECTED_KEYS = [
    ["eformsign-documents"],
    ["eformsign-doc-client-names"],
    ["eformsign-document-detail", "d1"],
    ["eformsign-document-details"],
  ];

  it("goes back to the detail after a save, refreshing what shows the document", async () => {
    await editProviderName();
    expect(mockReadValues).toHaveBeenCalledWith("d1");
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const reads = mockGetDocument.mock.calls.length;

    save();
    await tick();

    expect(mockSaveValues).toHaveBeenCalledWith("d1", { revision: 3, changes: { provider1Name: "새이름" } });
    expectEditView(false);
    expect(byDataComponent(EDIT)).toHaveFocus();
    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining(EXPECTED_KEYS));
    expect(mockGetDocument.mock.calls.length).toBeGreaterThan(reads);
    expect(mockToast).toHaveBeenCalledWith({ variant: "success", description: "문서를 수정했습니다." });
  });

  it("refreshes the same after an uncertain result and keeps the edit view with the typed value", async () => {
    mockSaveValues.mockRejectedValue(new Error("timeout"));
    await editProviderName();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");

    save();
    await tick();

    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining(EXPECTED_KEYS));
    expect(screen.getByLabelText("제공인력 1 성명")).toHaveValue("새이름");
    expectEditView(true);
    expect(byDataComponent(`${PANE}_body_form_reload`)).not.toBeNull();
  });

  it.each([
    ["the list and document", () => undefined],
    ["the role", () => mockAuthUser.mockReturnValue({ data: { branchRole: "staff" }, isFetching: true })],
  ])("keeps the edit view and the typed value when %s is refetched", async (_label, change) => {
    await editProviderName();
    change();
    mockGetDocument.mockResolvedValue({ ...reviewDoc(), updated_date: 1_700_000_000_001 });

    await act(async () => {
      jest.mocked(useEformsignDocumentEvents).mock.lastCall?.[0].onDocsChanged({});
    });
    await tick();

    expectEditView(true);
    expect(providerInput()).toHaveValue("새이름");
    expect(mockReadValues).toHaveBeenCalledTimes(1);
  });

  it("moves focus to the contract options when the new end date takes 문서 수정 away", async () => {
    mockReadValues.mockResolvedValue({ revision: 3, values: { contractEndDate: "2026-12-30" } });
    await openDetail();
    fireEvent.click(byDataComponent(EDIT)!);
    await tick();
    fireEvent.change(await screen.findByLabelText("계약 종료일"), { target: { value: "2027-03-15" } });

    save();
    await tick();

    expectEditView(false);
    expect(document.activeElement).toHaveAttribute("data-slot", "contract-options-trigger");
  });
});

describe("the edit view inside the detail sheet", () => {
  it("slides in below the sheet header without a second dialog", async () => {
    await openDetail();
    expectEditView(false);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(/김가나/);
    expect(byDataComponent(`${HEADER}_back`)).toBeNull();

    await openEditView();

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog")).toContainElement(byDataComponent(PANE));
    expectEditView(true);
    expect(editPane()).toHaveAccessibleName("문서 수정");
    expect(sheetClose()).toBeEnabled();
  });

  it("puts only the back control beside X, focuses it, and puts the title atop the scrolling body", async () => {
    await openDetail();
    await openEditView();

    const header = byDataComponent(HEADER)!;
    expect(header).toContainElement(headerBack());
    expect(header.querySelector("h1, h2, h3, [role='heading']")).toBeNull();
    expect(header).not.toHaveTextContent("문서 수정");
    expect(headerBack()).toHaveAccessibleName("계약 상세로 돌아가기");
    expect(headerBack()).toHaveTextContent("돌아가기");
    const title = screen.getByRole("heading", { level: 2, name: "문서 수정" });
    expect(byDataComponent(`${PANE}_body`)!.firstElementChild).toBe(title);
    expect(title).toHaveAttribute("data-component", `${PANE}_body_title`);
    expect(screen.getByRole("dialog")).toHaveAccessibleName("문서 수정");
    expect(headerBack()).toHaveFocus();
    expect(sheetTabOrder().slice(0, 3)).toEqual([headerBack(), sheetClose(), providerInput()]);
  });

  it.each([
    ["돌아가기", () => fireEvent.click(headerBack())],
    ["취소", () => fireEvent.click(byDataComponent(`${PANE}_footer_cancel`)!)],
    ["Escape", () => fireEvent.keyDown(providerInput(), { key: "Escape" })],
  ])("returns to the detail on %s and drops what was typed", async (_label, leave) => {
    await openDetail();
    await openEditView();
    fireEvent.change(providerInput(), { target: { value: "버릴값" } });

    leave();
    await tick();

    expectEditView(false);
    expect(sheetIsOpen()).toBe(true);
    expect(byDataComponent(EDIT)).toHaveFocus();
    expect(screen.getByRole("dialog")).toHaveAccessibleName(/김가나/);
    // Still drawn while it slides out, inert, then gone.
    expect(providerInput()).toHaveValue("버릴값");
    expect(headerBack().closest("[inert]")).not.toBeNull();
    await finishSlide();
    expect(byDataComponent(PANE)).toBeNull();
    expect(byDataComponent(`${HEADER}_back`)).toBeNull();

    await openEditView();
    expect(providerInput()).toHaveValue("이전이름");
    expect(mockReadValues).toHaveBeenCalledTimes(2);
  });

  it("starts from a fresh read when reopened before the slide has ended", async () => {
    await openDetail();
    await openEditView();
    fireEvent.change(providerInput(), { target: { value: "버릴값" } });
    fireEvent.click(headerBack());
    await tick();

    await openEditView();

    expectEditView(true);
    expect(providerInput()).toHaveValue("이전이름");
    expect(mockReadValues).toHaveBeenCalledTimes(2);
  });

  it("closes the sheet on a second Escape", async () => {
    await openDetail();
    await openEditView();

    fireEvent.keyDown(providerInput(), { key: "Escape" });
    await tick();
    expect(sheetIsOpen()).toBe(true);
    fireEvent.keyDown(byDataComponent(EDIT)!, { key: "Escape" });
    await tick();

    expect(sheetIsOpen()).toBe(false);
  });

  it.each([
    ["X", sheetClose],
    ["the scrim", () => byDataComponent("mobile_contracts_detail-sheet_stack_scrim")!],
  ])("closes with the whole sheet on %s and reopens at the detail", async (_label, target) => {
    await openDetail();
    await openEditView();

    fireEvent.click(target());
    await tick();

    expect(sheetIsOpen()).toBe(false);
    expect(byDataComponent(PANE)).toBeNull();

    fireEvent.click(byDataComponent(`${LIST}_body_row`)!);
    await tick();
    expectEditView(false);
    expect(byDataComponent(PANE)).toBeNull();
    expect(byDataComponent(`${HEADER}_back`)).toBeNull();
  });

  it("cannot be left while saving", async () => {
    mockSaveValues.mockReturnValue(new Promise(() => undefined));
    await openDetail();
    await openEditView();
    fireEvent.change(providerInput(), { target: { value: "새이름" } });
    fireEvent.click(byDataComponent(`${PANE}_footer_save`)!);
    await tick();

    const scrim = byDataComponent("mobile_contracts_detail-sheet_stack_scrim")!;
    for (const control of [sheetClose(), scrim, headerBack(), byDataComponent(`${PANE}_footer_cancel`)!]) {
      expect(control).toBeDisabled();
      fireEvent.click(control);
    }
    fireEvent.keyDown(editPane(), { key: "Escape" });
    await tick();

    expect(sheetIsOpen()).toBe(true);
    expectEditView(true);
  });
});
