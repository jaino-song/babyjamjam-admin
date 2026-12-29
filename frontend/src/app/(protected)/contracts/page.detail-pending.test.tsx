import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { eformsignApi } from "@/services/api";

import { ContractDetail } from "./page";

const mockEnqueue = jest.fn();

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/hooks/useBusinessDayCalendar", () => ({
  useBusinessDayCalendar: () => ({ calendar: undefined }),
}));
jest.mock("@/hooks/useVoucherData", () => ({ useAllVoucherPriceInfos: () => ({ data: [] }) }));
jest.mock("@/hooks/useEformsignDocumentJobs", () => ({
  useEnqueueEformsignDocumentFinalization: () => ({ mutateAsync: mockEnqueue, isPending: false }),
}));
jest.mock("@/services/api", () => ({
  eformsignApi: { getDocument: jest.fn(), reRequestDocument: jest.fn() },
  withEformsignReauth: <T,>(fn: () => Promise<T>) => fn(),
}));

const NAME = "desktop_contracts_detail";

// 060 + provider-review step resolves to "review needed" (the finalize action surface).
function reviewDocument(id: string, overrides: Partial<EformsignDocument> = {}): EformsignDocument {
  return {
    id, document_name: `${id} 목록 문서`, document_number: null, created_date: 1756800000000,
    updated_date: 1756800000000, template: undefined,
    creator: { recipient_type: "01", name: "Test" }, last_editor: { recipient_type: "01", name: "Test" },
    current_status: {
      status_type: "060", status_doc_type: "", status_doc_detail: "", step_type: "06", step_index: "3",
      step_name: "제공기관 검토", step_recipients: [{ recipient_type: "01" }], step_group: 0, expired_date: 0, _expired: false,
    },
    fields: [], next_status: [], previous_status: [], histories: [], recipients: [], detail_template_info: [],
    ...overrides,
  } as unknown as EformsignDocument;
}

const getDocument = jest.mocked(eformsignApi.getDocument);
const reRequestDocument = jest.mocked(eformsignApi.reRequestDocument);

type Deferred = { resolve: (value: EformsignDocument) => void; reject: (reason: unknown) => void };
function deferDetail(): Deferred {
  const handle = {} as Deferred;
  getDocument.mockImplementationOnce(() => new Promise((resolve, reject) => {
    handle.resolve = resolve;
    handle.reject = reject;
  }));
  return handle;
}

function tree(doc: EformsignDocument, onDeleteRequest = jest.fn(), reviewAction?: "finalize" | "preview") {
  return (
    <ContractDetail
      key={doc.id}
      data-component={NAME}
      document={doc}
      onDeleteRequest={onDeleteRequest}
      reviewAction={reviewAction}
    />
  );
}

function renderDetail(doc: EformsignDocument, onDeleteRequest = jest.fn(), reviewAction?: "finalize" | "preview") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrap = (node: React.ReactNode) => <QueryClientProvider client={client}>{node}</QueryClientProvider>;
  const view = render(wrap(tree(doc, onDeleteRequest, reviewAction)));
  return { ...view, client, onDeleteRequest, show: (next: EformsignDocument) => view.rerender(wrap(tree(next, onDeleteRequest, reviewAction))) };
}

const card = (container: HTMLElement) =>
  container.querySelector(`[data-component="${NAME}_content_document_contract-card"]`) as HTMLElement;
function rowOf(container: HTMLElement, label: string) {
  const labelNode = within(card(container)).getByText(label);
  return { labelNode, row: labelNode.parentElement as HTMLElement, value: labelNode.nextElementSibling as HTMLElement };
}
const WAITING_LABELS = ["템플릿", "문서번호", "이용자 서명완료일", "제공기관 최종확인일"];
const ALL_LABELS = ["문서명", ...WAITING_LABELS, "발송일", "문서 ID"];
const moreMenu = () => screen.getByRole("button", { name: "계약 작업 더보기" });

beforeEach(() => {
  jest.resetAllMocks();
  mockEnqueue.mockResolvedValue({ jobId: "job", status: "queued", existing: false });
});

it("gives every loading row its own selector and keeps a multi-line row's box the same height before and after the detail", async () => {
  const detail = deferDetail();
  const { container } = renderDetail(reviewDocument("doc-A"));

  const skeletonIds = Array.from(card(container).querySelectorAll("[data-component$='_skeleton']"))
    .map((node) => node.getAttribute("data-component"));
  expect(skeletonIds.length).toBeGreaterThan(1);
  expect(new Set(skeletonIds).size).toBe(skeletonIds.length);
  const rowIds = Array.from(card(container).querySelectorAll("[data-source-component='InfoRow']"))
    .map((node) => node.getAttribute("data-component"));
  expect(new Set(rowIds).size).toBe(rowIds.length);

  const boxBefore = rowOf(container, "문서 ID").value.className;
  expect(boxBefore).toContain("h-[calc(40px*var(--glint-ui-scale,1))]");
  await act(async () => { detail.resolve(reviewDocument("doc-A", { template: { id: "t", name: "상세 템플릿" }, document_number: "C-77" })); });
  await waitFor(() => expect(rowOf(container, "템플릿").value).toHaveTextContent("상세 템플릿"));
  expect(rowOf(container, "문서 ID").value.className).toBe(boxBefore);
});

it("pins the four contract info cards to one shrinkable grid track in both states, even with a 64-char address", async () => {
  const longAddress = "인천광역시남동구구월남로120번길가나다라마바사아자차카타파하1234567890abcdefghijklmnopqrstuv동";
  expect(longAddress).toHaveLength(64);
  const withAddress = (extra: Partial<EformsignDocument> = {}) =>
    reviewDocument("doc-A", { fields: [{ id: "이용자 주소", value: longAddress, type: "text" }] as never, ...extra });
  const detail = deferDetail();
  const { container } = renderDetail(withAddress());

  const cardOf = (key: string) => container.querySelector(`[data-component="${NAME}_content_${key}"]`) as HTMLElement;
  const panelOf = (key: string) => container.querySelector(`[data-panel="${key}"]`) as HTMLElement;
  const KEYS = ["document_client-card", "document_contract-card", "service_schedule-card", "service_pricing-card"];
  const assertTrack = () => {
    for (const key of ["document", "service"]) {
      // minmax(0,1fr): the track is the container width, never the content width.
      expect(panelOf(key).className).toContain("grid-cols-1");
      expect(panelOf(key).className).toContain("lg:grid-cols-2");
    }
    for (const key of KEYS) {
      expect(cardOf(key)).toBeInTheDocument();
      expect(cardOf(key).className).toContain("min-w-0");
      // The card's own implicit grid track must not size to content (auto -> 154.875/132.625px drift).
      expect(cardOf(key).className).toContain("grid-cols-[minmax(0,1fr)]");
    }
  };

  assertTrack();
  expect(card(container)).toBeInTheDocument();
  await act(async () => { detail.resolve(withAddress({ template: { id: "t", name: "상세 템플릿" } })); });
  await waitFor(() => expect(rowOf(container, "템플릿").value).toHaveTextContent("상세 템플릿"));
  assertTrack();

  const address = within(cardOf("document_client-card")).getByText(longAddress);
  expect(address.className).toContain("min-w-0");
  // The long address stays readable inside its fixed value box instead of widening the card.
  expect(address.closest("[data-component$='_value']")?.className).toContain("overflow-x-hidden");
});

it("keeps list-known name, id and sent date, waits on signature values and locks actions until the detail settles", async () => {
  const listDoc = reviewDocument("doc-A");
  const detail = deferDetail();
  const { container, onDeleteRequest } = renderDetail(listDoc);

  const pendingCard = card(container);
  const pendingNodes = ALL_LABELS.map((label) => rowOf(container, label));
  // List-confirmed values are real from the first render.
  expect(pendingNodes[0].value).toHaveTextContent("doc-A 목록 문서");
  expect(rowOf(container, "문서 ID").value).toHaveTextContent("doc-A");
  expect(rowOf(container, "발송일").value.querySelector('[data-slot="skeleton"]')).toBeNull();
  expect(rowOf(container, "발송일").value.textContent).toMatch(/\d/);
  // Only the signature/final-confirmation style values wait, with no false "none" dash.
  for (const label of WAITING_LABELS) {
    const { value } = rowOf(container, label);
    expect(value.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
    expect(value).not.toHaveTextContent("–");
  }
  // Actions that need the latest state stay locked and send nothing when pressed.
  expect(screen.getByRole("status", { name: "계약 작업 불러오는 중" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "문서 보기" })).toBeDisabled();
  expect(moreMenu()).toBeDisabled();
  fireEvent.click(moreMenu());
  fireEvent.keyDown(moreMenu(), { key: "Enter" });
  expect(screen.queryByRole("menuitem", { name: "삭제" })).not.toBeInTheDocument();
  expect(onDeleteRequest).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();

  await act(async () => { detail.resolve(reviewDocument("doc-A", { template: { id: "t", name: "상세 템플릿" }, document_number: "C-77" })); });

  // Same card and same row nodes: the frame persisted, only the waiting slots were filled.
  await waitFor(() => expect(rowOf(container, "템플릿").value).toHaveTextContent("상세 템플릿"));
  expect(card(container)).toBe(pendingCard);
  ALL_LABELS.forEach((label, index) => {
    expect(rowOf(container, label).labelNode).toBe(pendingNodes[index].labelNode);
    expect(rowOf(container, label).row).toBe(pendingNodes[index].row);
  });
  expect(rowOf(container, "문서번호").value).toHaveTextContent("C-77");
  expect(rowOf(container, "이용자 서명완료일").value).toHaveTextContent("–");
  expect(container.querySelector(`[data-component="${NAME}_content_document_contract-card"] [data-slot="skeleton"]`)).toBeNull();
  expect(rowOf(container, "문서명").value).toHaveTextContent("doc-A 목록 문서");

  // Once the current state arrived the permitted actions are reachable and fire exactly once.
  expect(screen.getByRole("button", { name: "검토 완료 확인" })).toBeEnabled();
  expect(moreMenu()).toBeEnabled();
  fireEvent.keyDown(moreMenu(), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "삭제" }));
  expect(onDeleteRequest).toHaveBeenCalledTimes(1);
  expect(onDeleteRequest).toHaveBeenCalledWith("doc-A");
});

it("never unlocks finalization from the list row after a rejection, reports the failure and recovers on retry", async () => {
  const listDoc = reviewDocument("doc-A");
  getDocument.mockRejectedValueOnce(new Error("detail failed"));
  const { container, onDeleteRequest } = renderDetail(listDoc);

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
  // List-confirmed values stay; values only the detail knows are explicitly unavailable, not "none".
  expect(rowOf(container, "문서명").value).toHaveTextContent("doc-A 목록 문서");
  expect(rowOf(container, "문서 ID").value).toHaveTextContent("doc-A");
  for (const label of WAITING_LABELS) {
    expect(rowOf(container, label).value).toHaveTextContent("확인 불가");
    expect(rowOf(container, label).value.querySelector('[data-slot="skeleton"]')).toBeNull();
  }
  expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "문서 보기" })).toBeDisabled();
  expect(moreMenu()).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "문서 보기" }));
  fireEvent.click(moreMenu());
  expect(onDeleteRequest).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();

  getDocument.mockResolvedValueOnce(reviewDocument("doc-A", { template: { id: "t", name: "상세 템플릿" } }));
  fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
  expect(await screen.findByRole("button", { name: "검토 완료 확인" })).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(rowOf(container, "템플릿").value).toHaveTextContent("상세 템플릿");
  expect(getDocument).toHaveBeenCalledTimes(2);
});

it("switching to document B clears everything of A and waits for B's own detail", async () => {
  const docA = reviewDocument("doc-A", { document_name: "A 문서" });
  const docB = reviewDocument("doc-B", { document_name: "B 문서" });
  getDocument.mockResolvedValueOnce(reviewDocument("doc-A", { document_name: "A 문서", template: { id: "t", name: "A 템플릿" }, document_number: "A-1" }));
  const { container, show } = renderDetail(docA);
  await waitFor(() => expect(rowOf(container, "템플릿").value).toHaveTextContent("A 템플릿"));
  expect(screen.getByRole("button", { name: "검토 완료 확인" })).toBeEnabled();

  const detailB = deferDetail();
  show(docB);
  expect(container).not.toHaveTextContent("A 문서");
  expect(container).not.toHaveTextContent("A 템플릿");
  expect(container).not.toHaveTextContent("A-1");
  expect(container).not.toHaveTextContent("doc-A");
  expect(rowOf(container, "문서명").value).toHaveTextContent("B 문서");
  expect(rowOf(container, "문서 ID").value).toHaveTextContent("doc-B");
  for (const label of WAITING_LABELS) {
    expect(rowOf(container, label).value.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
  }
  expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();
  expect(moreMenu()).toBeDisabled();

  await act(async () => { detailB.resolve(reviewDocument("doc-B", { document_name: "B 문서", template: { id: "t", name: "B 템플릿" } })); });
  await waitFor(() => expect(rowOf(container, "템플릿").value).toHaveTextContent("B 템플릿"));
  expect(container).not.toHaveTextContent("A 템플릿");
  expect(screen.getByRole("button", { name: "검토 완료 확인" })).toBeEnabled();
});

it("keeps cached values but locks finalization and the more menu when a later detail refetch is rejected, until a retry succeeds", async () => {
  const listDoc = reviewDocument("doc-A");
  getDocument.mockResolvedValueOnce(reviewDocument("doc-A", { template: { id: "t", name: "캐시 템플릿" } }));
  const { container, client, onDeleteRequest } = renderDetail(listDoc);

  fireEvent.click(await screen.findByRole("button", { name: "검토 완료 확인" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByPlaceholderText("YYYY-MM-DD"), { target: { value: "2026-12-31" } });
  expect(within(dialog).getByRole("button", { name: "완료" })).toBeEnabled();

  getDocument.mockRejectedValueOnce(new Error("refetch failed"));
  await act(async () => { await client.invalidateQueries({ queryKey: ["eformsign-documents", "detail", "doc-A"] }); });

  // The modal dialog hides the page content from the accessibility tree while it is open.
  const alert = await screen.findByRole("alert", { hidden: true });
  expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
  // Cached values stay visible, not replaced by "확인 불가" or a skeleton.
  expect(rowOf(container, "템플릿").value).toHaveTextContent("캐시 템플릿");
  // An already open final-confirm dialog cannot submit stale state.
  const doneButton = within(screen.getByRole("dialog")).getByRole("button", { name: "완료" });
  expect(doneButton).toBeDisabled();
  fireEvent.click(doneButton);
  expect(mockEnqueue).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "취소" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

  expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "문서 보기" })).toBeDisabled();
  expect(moreMenu()).toBeDisabled();
  fireEvent.keyDown(moreMenu(), { key: "Enter" });
  expect(screen.queryByRole("menuitem", { name: "삭제" })).not.toBeInTheDocument();
  expect(onDeleteRequest).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();

  getDocument.mockResolvedValueOnce(reviewDocument("doc-A", { template: { id: "t", name: "새 템플릿" } }));
  fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
  expect(await screen.findByRole("button", { name: "검토 완료 확인" })).toBeEnabled();
  expect(moreMenu()).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(rowOf(container, "템플릿").value).toHaveTextContent("새 템플릿");
});

const refetch = (client: QueryClient) =>
  act(async () => { await client.invalidateQueries({ queryKey: ["eformsign-documents", "detail", "doc-A"] }); });

it("keeps an already open service-record 완료 confirmation open and unsubmittable after a rejected refetch", async () => {
  getDocument.mockResolvedValueOnce(reviewDocument("doc-A", { template: { id: "t", name: "캐시 템플릿" } }));
  const { client } = renderDetail(reviewDocument("doc-A"), jest.fn(), "preview");

  fireEvent.click(await screen.findByRole("button", { name: "검토하기" }));
  const confirm = await screen.findByRole("dialog", { name: "완료할까요?" });
  expect(within(confirm).getByRole("button", { name: "완료" })).toBeEnabled();

  getDocument.mockRejectedValueOnce(new Error("refetch failed"));
  await refetch(client);
  await screen.findByRole("alert", { hidden: true });

  const done = within(screen.getByRole("dialog", { name: "완료할까요?" })).getByRole("button", { name: "완료" });
  expect(done).toBeDisabled();
  fireEvent.click(done);
  // Nothing was sent and the confirmation was not dismissed by the blocked click.
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "완료할까요?" })).toBeInTheDocument();
});

it("blocks an open contract final-confirm dialog when a later detail response is no longer 검토 필요", async () => {
  getDocument.mockResolvedValueOnce(reviewDocument("doc-A"));
  const { client } = renderDetail(reviewDocument("doc-A"));

  fireEvent.click(await screen.findByRole("button", { name: "검토 완료 확인" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByPlaceholderText("YYYY-MM-DD"), { target: { value: "2026-12-31" } });
  expect(within(dialog).getByRole("button", { name: "완료" })).toBeEnabled();

  getDocument.mockResolvedValueOnce(reviewDocument("doc-A", { display_status: "voided" }));
  await refetch(client);

  await waitFor(() =>
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "완료" })).toBeDisabled());
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "완료" }));
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it("closes an already open more menu when the detail refetch fails and does not run its items", async () => {
  getDocument.mockResolvedValueOnce(reviewDocument("doc-A"));
  const { client, onDeleteRequest } = renderDetail(reviewDocument("doc-A"));

  await screen.findByRole("button", { name: "검토 완료 확인" });
  fireEvent.keyDown(moreMenu(), { key: "Enter" });
  const deleteItem = await screen.findByRole("menuitem", { name: "삭제" });

  getDocument.mockRejectedValueOnce(new Error("refetch failed"));
  await refetch(client);
  await screen.findByRole("alert");

  await waitFor(() => expect(screen.queryByRole("menuitem", { name: "삭제" })).not.toBeInTheDocument());
  fireEvent.click(deleteItem);
  expect(onDeleteRequest).not.toHaveBeenCalled();
  expect(moreMenu()).toBeDisabled();
});

// Starts a refetch without waiting for it, so the response can be held while the dialog is open.
const startRefetch = (client: QueryClient) => {
  act(() => { void client.invalidateQueries({ queryKey: ["eformsign-documents", "detail", "doc-A"] }); });
};

it("locks an open contract final-confirm dialog while the invalidated detail is refetching and submits once it settles on 검토 필요", async () => {
  getDocument.mockResolvedValueOnce(reviewDocument("doc-A"));
  const { client } = renderDetail(reviewDocument("doc-A"));

  fireEvent.click(await screen.findByRole("button", { name: "검토 완료 확인" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByPlaceholderText("YYYY-MM-DD"), { target: { value: "2026-12-31" } });
  expect(within(dialog).getByRole("button", { name: "완료" })).toBeEnabled();

  const held = deferDetail();
  startRefetch(client);
  await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(2));

  const done = within(screen.getByRole("dialog")).getByRole("button", { name: "완료" });
  expect(done).toBeDisabled();
  fireEvent.click(done);
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeInTheDocument();

  await act(async () => { held.resolve(reviewDocument("doc-A")); });
  await waitFor(() =>
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "완료" })).toBeEnabled());
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "완료" }));
  await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
});

it("keeps an open contract final-confirm dialog unsubmittable when the held refetch resolves as voided", async () => {
  getDocument.mockResolvedValueOnce(reviewDocument("doc-A"));
  const { client } = renderDetail(reviewDocument("doc-A"));

  fireEvent.click(await screen.findByRole("button", { name: "검토 완료 확인" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByPlaceholderText("YYYY-MM-DD"), { target: { value: "2026-12-31" } });

  const held = deferDetail();
  startRefetch(client);
  await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(2));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "완료" }));

  await act(async () => { held.resolve(reviewDocument("doc-A", { display_status: "voided" })); });
  await waitFor(() =>
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "완료" })).toBeDisabled());
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "완료" }));
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it("locks an open service-record 완료 confirmation while the invalidated detail is refetching", async () => {
  getDocument.mockResolvedValueOnce(reviewDocument("doc-A"));
  const { client } = renderDetail(reviewDocument("doc-A"), jest.fn(), "preview");

  fireEvent.click(await screen.findByRole("button", { name: "검토하기" }));
  const confirm = await screen.findByRole("dialog", { name: "완료할까요?" });
  expect(within(confirm).getByRole("button", { name: "완료" })).toBeEnabled();

  const held = deferDetail();
  startRefetch(client);
  await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(2));

  const done = within(screen.getByRole("dialog", { name: "완료할까요?" })).getByRole("button", { name: "완료" });
  expect(done).toBeDisabled();
  fireEvent.click(done);
  expect(mockEnqueue).not.toHaveBeenCalled();

  await act(async () => { held.resolve(reviewDocument("doc-A")); });
  await waitFor(() =>
    expect(within(screen.getByRole("dialog", { name: "완료할까요?" })).getByRole("button", { name: "완료" })).toBeEnabled());
});

function rerequestDocument(overrides: Partial<EformsignDocument> = {}): EformsignDocument {
  const base = reviewDocument("doc-A");
  return reviewDocument("doc-A", {
    current_status: {
      ...base.current_status!,
      step_type: "05",
      step_index: "2",
      step_recipients: [{ recipient_type: "01", sms: "01012345678" }],
    },
    ...overrides,
  } as Partial<EformsignDocument>);
}

async function openReRequestDialog() {
  const trigger = await screen.findByRole("button", { name: "계약 작업 더보기" });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "재요청" }));
  return screen.findByRole("dialog");
}
const reRequestButton = () => within(screen.getByRole("dialog")).getByRole("button", { name: "재요청" });

describe("an already open 재요청 dialog", () => {
  beforeEach(() => {
    reRequestDocument.mockResolvedValue(undefined as never);
  });

  it("cannot submit while the detail is refetching or after the refetch is rejected, and submits once after a good refetch", async () => {
    getDocument.mockResolvedValueOnce(rerequestDocument());
    const { client } = renderDetail(rerequestDocument());
    await openReRequestDialog();
    await waitFor(() => expect(reRequestButton()).toBeEnabled());

    const held = deferDetail();
    startRefetch(client);
    await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(2));
    expect(reRequestButton()).toBeDisabled();
    fireEvent.click(reRequestButton());
    expect(reRequestDocument).not.toHaveBeenCalled();

    await act(async () => { held.reject(new Error("refetch failed")); });
    await screen.findByRole("alert", { hidden: true });
    expect(reRequestButton()).toBeDisabled();
    fireEvent.click(reRequestButton());
    expect(reRequestDocument).not.toHaveBeenCalled();

    getDocument.mockResolvedValueOnce(rerequestDocument());
    await act(async () => { await client.refetchQueries({ queryKey: ["eformsign-documents", "detail", "doc-A"] }); });
    await waitFor(() => expect(reRequestButton()).toBeEnabled());
    fireEvent.click(reRequestButton());
    await waitFor(() => expect(reRequestDocument).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["voided", { display_status: "voided" } as Partial<EformsignDocument>],
    ["moved past the re-requestable step", {
      current_status: { ...reviewDocument("doc-A").current_status!, step_type: "06", step_index: "3" },
    } as Partial<EformsignDocument>],
  ])("cannot submit when the settled detail is %s", async (_label, overrides) => {
    getDocument.mockResolvedValueOnce(rerequestDocument());
    const { client } = renderDetail(rerequestDocument());
    await openReRequestDialog();
    await waitFor(() => expect(reRequestButton()).toBeEnabled());

    getDocument.mockResolvedValueOnce(rerequestDocument(overrides));
    await refetch(client);

    await waitFor(() => expect(reRequestButton()).toBeDisabled());
    fireEvent.click(reRequestButton());
    expect(reRequestDocument).not.toHaveBeenCalled();
  });
});

describe("a re-request dialog whose recipient changes underneath it", () => {
  const phoneInput = () => within(screen.getByRole("dialog")).getByLabelText("전송 전화번호") as HTMLInputElement;
  const movedRecipient = (stepIndex: string) => rerequestDocument({
    current_status: {
      ...rerequestDocument().current_status!,
      step_index: stepIndex,
      step_recipients: [{ recipient_type: "01", sms: "01099998888" }],
    },
  } as Partial<EformsignDocument>);

  const confirmChangedRecipient = async () => {
    fireEvent.click(await within(screen.getByRole("dialog")).findByRole("button", { name: "변경 확인" }));
    await waitFor(() => expect(reRequestButton()).toBeEnabled());
  };

  beforeEach(() => {
    reRequestDocument.mockResolvedValue(undefined as never);
  });

  it.each([
    ["the same step", "2"],
    ["another re-requestable step", "4"],
  ])("shows the new recipient and sends no override for an untouched field on %s", async (_label, stepIndex) => {
    getDocument.mockResolvedValueOnce(rerequestDocument());
    const { client } = renderDetail(rerequestDocument());
    await openReRequestDialog();
    await waitFor(() => expect(reRequestButton()).toBeEnabled());
    expect(phoneInput().value).toBe("010-1234-5678");

    getDocument.mockResolvedValueOnce(movedRecipient(stepIndex));
    await refetch(client);
    await waitFor(() => expect(phoneInput().value).toBe("010-9999-8888"));
    await confirmChangedRecipient();

    fireEvent.click(reRequestButton());
    await waitFor(() => expect(reRequestDocument).toHaveBeenCalledTimes(1));
    expect(reRequestDocument.mock.calls[0][1]).toMatchObject({ stepSeq: stepIndex, recipientPhone: undefined });
  });

  it.each([
    ["the same step", "2"],
    ["another re-requestable step", "4"],
  ])("locks submission on %s until the user confirms the changed recipient", async (_label, stepIndex) => {
    getDocument.mockResolvedValueOnce(rerequestDocument());
    const { client } = renderDetail(rerequestDocument());
    await openReRequestDialog();
    await waitFor(() => expect(reRequestButton()).toBeEnabled());

    getDocument.mockResolvedValueOnce(movedRecipient(stepIndex));
    await refetch(client);
    expect(await within(screen.getByRole("dialog")).findByText(/수신자나 단계가 바뀌었어요/)).toBeInTheDocument();
    expect(reRequestButton()).toBeDisabled();
    fireEvent.click(reRequestButton());
    expect(reRequestDocument).not.toHaveBeenCalled();

    await confirmChangedRecipient();
    expect(within(screen.getByRole("dialog")).queryByText(/수신자나 단계가 바뀌었어요/)).not.toBeInTheDocument();
    expect(reRequestButton()).toBeEnabled();
  });

  it("treats a replacement recipient with the same number as changed and drops the number typed for the earlier one", async () => {
    getDocument.mockResolvedValueOnce(rerequestDocument());
    const { client } = renderDetail(rerequestDocument());
    await openReRequestDialog();
    await waitFor(() => expect(reRequestButton()).toBeEnabled());
    fireEvent.change(phoneInput(), { target: { value: "010-5555-6666" } });

    getDocument.mockResolvedValueOnce(rerequestDocument({
      current_status: {
        ...rerequestDocument().current_status!,
        step_recipients: [{ recipient_type: "01", id: "other-recipient", name: "다른 수신자", sms: "01012345678" }],
      },
    } as Partial<EformsignDocument>));
    await refetch(client);
    await within(screen.getByRole("dialog")).findByText(/수신자나 단계가 바뀌었어요/);
    expect(reRequestButton()).toBeDisabled();
    expect(phoneInput().value).toBe("010-1234-5678");

    await confirmChangedRecipient();
    fireEvent.click(reRequestButton());
    await waitFor(() => expect(reRequestDocument).toHaveBeenCalledTimes(1));
    expect(reRequestDocument.mock.calls[0][1]).toMatchObject({ recipientPhone: undefined });
  });

  it("sends only what the user typed, and drops a typed number once the recipient it was typed against changed", async () => {
    getDocument.mockResolvedValueOnce(rerequestDocument());
    const { client } = renderDetail(rerequestDocument());
    await openReRequestDialog();
    await waitFor(() => expect(reRequestButton()).toBeEnabled());

    fireEvent.change(phoneInput(), { target: { value: "010-5555-6666" } });
    expect(phoneInput().value).toBe("010-5555-6666");

    getDocument.mockResolvedValueOnce(movedRecipient("2"));
    await refetch(client);
    await waitFor(() => expect(phoneInput().value).toBe("010-9999-8888"));
    await confirmChangedRecipient();
    fireEvent.click(reRequestButton());
    await waitFor(() => expect(reRequestDocument).toHaveBeenCalledTimes(1));
    expect(reRequestDocument.mock.calls[0][1]).toMatchObject({ recipientPhone: undefined });
  });

  it("still sends an explicit number typed against the current recipient", async () => {
    getDocument.mockResolvedValueOnce(rerequestDocument());
    renderDetail(rerequestDocument());
    await openReRequestDialog();
    await waitFor(() => expect(reRequestButton()).toBeEnabled());

    fireEvent.change(phoneInput(), { target: { value: "010-5555-6666" } });
    fireEvent.click(reRequestButton());
    await waitFor(() => expect(reRequestDocument).toHaveBeenCalledTimes(1));
    expect(reRequestDocument.mock.calls[0][1]).toMatchObject({
      recipientPhone: { countryCode: "+82", phoneNumber: "01055556666" },
    });
  });
});

it("treats a detail response for another document as a failed load: nothing of it is shown, actions stay closed and retry recovers", async () => {
  getDocument.mockResolvedValueOnce(reviewDocument("doc-B", { document_name: "B 문서", template: { id: "t", name: "B 템플릿" } }));
  const { container } = renderDetail(reviewDocument("doc-A"));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
  expect(screen.queryByRole("status", { name: "계약 작업 불러오는 중" })).not.toBeInTheDocument();
  expect(container).not.toHaveTextContent("B 문서");
  expect(container).not.toHaveTextContent("B 템플릿");
  expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "문서 보기" })).toBeDisabled();
  expect(moreMenu()).toBeDisabled();
  expect(mockEnqueue).not.toHaveBeenCalled();

  getDocument.mockResolvedValueOnce(reviewDocument("doc-A", { template: { id: "t", name: "A 템플릿" } }));
  fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
  expect(await screen.findByRole("button", { name: "검토 완료 확인" })).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(rowOf(container, "템플릿").value).toHaveTextContent("A 템플릿");
});

describe("the detail frame while the detail resolves", () => {
  // The mirror list converter never emits expired_date; only the detail carries it.
  const withoutExpiry = (doc: EformsignDocument): EformsignDocument => {
    const { expired_date: _omitted, ...status } = doc.current_status!;
    return { ...doc, current_status: status as EformsignDocument["current_status"] };
  };
  const withExpiry = (doc: EformsignDocument): EformsignDocument => ({
    ...doc, current_status: { ...doc.current_status!, expired_date: 1756900000000 },
  });
  const actions = (container: HTMLElement) =>
    container.querySelector(`[data-component="${NAME}_header-action_actions"]`) as HTMLElement;
  const chip = (container: HTMLElement, name: "completed" | "expired") =>
    container.querySelector(`[data-component="${NAME}_header_title-group_subtitle_chips_${name}"]`) as HTMLElement;
  const subtitleChips = (container: HTMLElement) =>
    container.querySelector(`[data-component="${NAME}_header_title-group"]`)!.textContent ?? "";

  it("keeps the action frame, its 문서 보기 slot and every card row put from pending through the review result", async () => {
    const detail = deferDetail();
    const { container } = renderDetail(withoutExpiry(reviewDocument("doc-A")));

    const frame = actions(container);
    const preview = screen.getByRole("button", { name: "문서 보기" });
    const CARD_LABELS = [...ALL_LABELS, "서명 완료일"];
    const rowsBefore = CARD_LABELS.map((label) => rowOf(container, label).row);
    const rowCountBefore = rowsBefore[0].parentElement!.children.length;
    expect(preview.parentElement).toBe(frame);
    expect(screen.getByRole("status", { name: "계약 작업 불러오는 중" }).parentElement).toBe(frame);
    // The completion row keeps its label while its value waits; list-derived dates are not exposed.
    expect(rowOf(container, "서명 완료일").value.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
    // The list row carries no expiry, yet the chip is laid out: its label is there, its date is not (only a
    // hidden, aria-hidden sizer the width of a date stands in until the detail settles).
    expect(subtitleChips(container)).toContain("만료일");
    expect(subtitleChips(container)).not.toContain("2025.09.03");
    expect(chip(container, "expired").querySelector('[aria-hidden="true"].invisible')).toBeInTheDocument();
    expect(chip(container, "expired").querySelector('[data-slot="skeleton"]')).toBeInTheDocument();

    await act(async () => { detail.resolve(withExpiry(reviewDocument("doc-A"))); });
    const review = await screen.findByRole("button", { name: "검토 완료 확인" });

    expect(actions(container)).toBe(frame);
    expect(screen.getByRole("button", { name: "문서 보기" })).toBe(preview);
    expect(review.parentElement).toBe(frame);
    expect(frame.children).toHaveLength(2);
    CARD_LABELS.forEach((label, index) => expect(rowOf(container, label).row).toBe(rowsBefore[index]));
    expect(rowsBefore[0].parentElement!.children).toHaveLength(rowCountBefore);
    expect(rowOf(container, "서명 완료일").value).toHaveTextContent("–");
    expect(subtitleChips(container)).toMatch(/만료일:\s*\d/);
    expect(chip(container, "expired").querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  const withStatus = (id: string, statusType: string, expiry: number | undefined): EformsignDocument => {
    const base = reviewDocument(id);
    return reviewDocument(id, {
      current_status: { ...base.current_status!, status_type: statusType, expired_date: expiry },
      updated_date: 1756850000000,
    } as Partial<EformsignDocument>);
  };
  const part = (container: HTMLElement, name: "completed" | "expired") => {
    const root = chip(container, name);
    const value = container.querySelector(
      `[data-component="${NAME}_header_title-group_subtitle_chips_${name}_value"]`,
    ) as HTMLElement;
    const label = container.querySelector(
      `[data-component="${NAME}_header_title-group_subtitle_chips_${name}_label"]`,
    ) as HTMLElement;
    return { root, label, value, sizer: value.firstElementChild as HTMLElement, icon: root.firstElementChild as Element };
  };
  const shown = (container: HTMLElement, name: "completed" | "expired") => {
    const { value } = part(container, name);
    return value.children.length > 1 && !value.children[1].matches('[data-slot="skeleton"]')
      ? value.children[1].textContent
      : null;
  };

  const TRANSITIONS = [
    { name: "060 → 003", list: "060", detail: "003", completed: true, expired: true },
    { name: "003 → 003", list: "003", detail: "003", completed: true, expired: true },
    { name: "003 → 060", list: "003", detail: "060", completed: false, expired: true },
    { name: "060 → 060, no expiry", list: "060", detail: "060", completed: false, expired: false },
  ] as const;

  it.each(TRANSITIONS)(
    "keeps both date chips and their value slots as the same nodes from pending through the result: $name",
    async ({ list, detail: detailStatus, completed, expired }) => {
      const expiry = expired ? 1757500000000 : undefined;
      const detail = deferDetail();
      const { container } = renderDetail(withoutExpiry(withStatus("doc-A", list, 0)));

      const chips = chip(container, "completed").parentElement!;
      const before = {
        completed: part(container, "completed"),
        expired: part(container, "expired"),
      };
      // Sent, completion and expiry chips exist from the first paint, whatever the list row says.
      expect(chips.children).toHaveLength(3);
      expect(chips).toHaveClass("flex-wrap");
      expect(chips).not.toHaveClass("whitespace-nowrap");
      [...chips.children].forEach((node) => expect(node).toHaveClass("whitespace-nowrap", "shrink-0"));
      for (const name of ["completed", "expired"] as const) {
        const { root, label, value, sizer } = before[name];
        expect(root).not.toHaveClass("invisible");
        expect(root).not.toHaveAttribute("aria-hidden");
        expect(label).toHaveTextContent(name === "completed" ? "서명 완료일:" : "만료일:");
        expect(value).toHaveClass("relative", "inline-flex", "shrink-0", "tabular-nums");
        expect(value.parentElement).toBe(root);
        expect(sizer).toHaveAttribute("aria-hidden", "true");
        expect(sizer).toHaveClass("invisible");
        expect(value.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
        expect(shown(container, name)).toBeNull();
      }

      await act(async () => { detail.resolve(withStatus("doc-A", detailStatus, expiry)); });
      await waitFor(() => expect(before.expired.value.querySelector('[data-slot="skeleton"]')).toBeNull());

      expect(chip(container, "completed").parentElement).toBe(chips);
      expect(chips.children).toHaveLength(3);
      for (const name of ["completed", "expired"] as const) {
        const now = part(container, name);
        const was = before[name];
        // Same DOM nodes: nothing was mounted, unmounted or replaced.
        expect(now.root).toBe(was.root);
        expect(now.label).toBe(was.label);
        expect(now.value).toBe(was.value);
        expect(now.sizer).toBe(was.sizer);
        expect(now.icon).toBe(was.icon);
        expect(now.value).toHaveClass("relative", "inline-flex", "shrink-0", "tabular-nums");
        expect(now.sizer).toHaveClass("invisible");
        expect(now.sizer).toHaveAttribute("aria-hidden", "true");
      }
      const completedDate = formatDateForDisplay(1756850000000);
      const expiredDate = formatDateForDisplay(1757500000000);
      expect(shown(container, "completed")).toBe(completed ? completedDate : null);
      expect(shown(container, "expired")).toBe(expired ? expiredDate : null);
      for (const [name, has] of [["completed", completed], ["expired", expired]] as const) {
        const { root } = part(container, name);
        // A chip with no date keeps its space but is invisible and hidden from assistive tech.
        expect(root.classList.contains("invisible")).toBe(!has);
        if (has) expect(root).not.toHaveAttribute("aria-hidden");
        else expect(root).toHaveAttribute("aria-hidden", "true");
      }
      // A list-row status never leaks a date the settled detail does not have.
      if (!completed) expect(subtitleChips(container)).not.toContain(completedDate);
    },
  );

  it("keeps the expiry slot, invisible, when the settled detail has no expiry date", async () => {
    const plain = (id: string) => withoutExpiry(reviewDocument(id));
    const detail = deferDetail();
    const { container } = renderDetail(plain("doc-A"));

    const expiredChip = chip(container, "expired");
    const chips = expiredChip.parentElement!;
    const childCount = chips.children.length;
    expect(expiredChip).not.toHaveClass("invisible");
    expect(expiredChip.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();

    await act(async () => { detail.resolve(plain("doc-A")); });
    await waitFor(() => expect(chip(container, "expired").querySelector('[data-slot="skeleton"]')).toBeNull());

    expect(chip(container, "expired")).toBe(expiredChip);
    expect(chips.children).toHaveLength(childCount);
    // The slot keeps its width but shows nothing and is hidden from assistive tech.
    expect(expiredChip).toHaveClass("invisible");
    expect(expiredChip).toHaveAttribute("aria-hidden", "true");
  });

  it("renders the date skeletons as inline elements inside the subtitle paragraph", async () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    const completedDoc = withoutExpiry(reviewDocument("doc-A", {
      current_status: { ...reviewDocument("doc-A").current_status!, status_type: "003" },
    } as Partial<EformsignDocument>));
    const detail = deferDetail();
    const { container } = renderDetail(completedDoc);

    const subtitle = container.querySelector('[data-slot="panel-subtitle"]') as HTMLElement;
    const skeletons = subtitle.querySelectorAll('[data-slot="skeleton"]');
    expect(skeletons.length).toBeGreaterThanOrEqual(2);
    skeletons.forEach((node) => expect(node.tagName).toBe("SPAN"));
    expect(subtitle.querySelector("div")).toBeNull();
    // The skeletons stay inside the subtitle instead of being moved out by the HTML parser.
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(skeletons.length);
    const nestingWarnings = errors.mock.calls.filter((call) => String(call[0]).includes("validateDOMNesting"));
    expect(nestingWarnings).toHaveLength(0);
    errors.mockRestore();

    await act(async () => { detail.resolve(completedDoc); });
  });

  it("keeps the same frame and 문서 보기 slot for a document with no review action", async () => {
    const plain = (id: string) => reviewDocument(id, { display_status: "voided" });
    const detail = deferDetail();
    const { container } = renderDetail(plain("doc-A"));
    const frame = actions(container);
    const preview = screen.getByRole("button", { name: "문서 보기" });
    expect(preview).toBeDisabled();

    await act(async () => { detail.resolve(plain("doc-A")); });
    await waitFor(() => expect(screen.queryByRole("status", { name: "계약 작업 불러오는 중" })).not.toBeInTheDocument());
    expect(actions(container)).toBe(frame);
    expect(screen.getByRole("button", { name: "문서 보기" })).toBe(preview);
    expect(preview).toBeEnabled();
    expect(frame.children).toHaveLength(1);
  });
});
