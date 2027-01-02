import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { toast } from "@/hooks/use-toast";
import type { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import type { ContractJob } from "@/lib/eformsign/document-jobs-contract";
import { isRecoveryBridgeNonce, RECOVERY_BRIDGE_CHANNEL, RECOVERY_BRIDGE_PATH } from "@/lib/eformsign/recovery-bridge";
import { readLayoutCountHint, rememberLayoutCount } from "@/lib/layout-count-hint";

import { ContractDocumentJobsNotice } from "./ContractDocumentJobsNotice";

jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
const mockUseBackClosesLayer = jest.fn<void, Parameters<typeof useBackClosesLayer>>();
jest.mock("@/hooks/use-back-closes-layer", () => ({
  useBackClosesLayer: (...args: Parameters<typeof useBackClosesLayer>) => mockUseBackClosesLayer(...args),
}));

const branchId = "qa-branch";
const layoutHintKey = `contract-jobs:${branchId}`;
const noticeSkeleton = '[data-component$="_notice-skeleton"]';
const jobId = "e9226841-8628-41b2-85c3-d3e716dc7500";
const otherJobId = "e9226841-8628-41b2-85c3-d3e716dc7501";
const time = "2026-12-30T05:30:00.000Z";
const job: ContractJob = {
  jobId, status: "failed", source: "staff", documentKind: "service_contract",
  jobType: "create_document", clientName: "김하늘", attempts: 3,
  createdAt: time, startedAt: time, completedAt: time, updatedAt: time,
  recoveryKind: "verify_result", recoveryPresentation: "iframe", failureReasonCode: null,
  claimed: false, retryable: false, cancellable: false,
};
const doc = { companyId: "company", templateId: "template", documentId: "same-document" };
const editable = () => ({ jobId, claimEpoch: "4", claimExpiresAt: new Date(Date.now() + 600_000).toISOString(), kind: "editable", document: doc });
const compose = (remaining = 600_000) => ({
  jobId, claimEpoch: "4", claimExpiresAt: new Date(Date.now() + remaining).toISOString(), kind: "compose",
  document: { companyId: doc.companyId, templateId: doc.templateId, prefill: {
    document_name: `계약서 [${"a".repeat(32)}]`,
    fields: [{ id: "이용자 성명", value: "테스트 고객" }],
    recipients: [{ step_idx: "2", step_type: "05", name: "테스트 고객", id: "", use_sms: true, use_mail: false }],
  } },
});
const verified = { jobId, claimEpoch: "4", kind: "verified" };

function response(data: unknown, status = 200) {
  return { status, json: async () => data } as Response;
}

let jobs: ContractJob[];
let read: jest.Mock;
let openRecovery: jest.Mock;
let verifyRecovery: jest.Mock;
let retry: jest.Mock;
let cancel: jest.Mock;
let fetchCalls: jest.Mock;
let queryClient: QueryClient;

const originalFetch = global.fetch;

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  document.cookie = `selected_branch_id=${branchId}; path=/`;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  jobs = [job];
  read = jest.fn(() => response({ requiresAttention: jobs }));
  openRecovery = jest.fn(() => response(editable()));
  verifyRecovery = jest.fn(() => {
    jobs = [];
    return response(verified);
  });
  retry = jest.fn();
  cancel = jest.fn();
  fetchCalls = jest.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/recovery/open")) return openRecovery(init);
    if (url.endsWith("/recovery/verify")) return verifyRecovery(init);
    if (url.endsWith("/retry")) return retry(init);
    if (url.endsWith("/cancel")) return cancel(init);
    if (url === "/api/eformsign-docs/jobs") return read(init);
    throw new Error("Unexpected request");
  });
  global.fetch = fetchCalls;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
  document.cookie = "selected_branch_id=; Max-Age=0; path=/";
});

function mount(reactStrictMode = false, enabled?: boolean) {
  const onContractsChanged = jest.fn();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ContractDocumentJobsNotice data-component="mobile_contracts_page_document-jobs" branchId={branchId} onContractsChanged={onContractsChanged} enabled={enabled} />
    </QueryClientProvider>,
    { reactStrictMode },
  );
  return { onContractsChanged, ...view };
}

it("reserves the notice while the list request is pending and shows the resolved jobs", async () => {
  rememberLayoutCount(layoutHintKey, 2);
  let finish!: (value: Response) => void;
  read.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  const { container } = mount();

  expect(fetchCalls).toHaveBeenCalledWith("/api/eformsign-docs/jobs", expect.anything());
  expect(container.querySelector(noticeSkeleton)).toBeInTheDocument();
  expect(screen.queryByText(/문서 처리 실패/)).not.toBeInTheDocument();

  finish(response({ requiresAttention: [job, { ...job, jobId: otherJobId }] }));
  expect(await screen.findByRole("button", { name: "문서 처리 실패 2건" })).toBeInTheDocument();
  expect(container.querySelector(noticeSkeleton)).not.toBeInTheDocument();
  expect(readLayoutCountHint(layoutHintKey)).toBe(2);
});

it("renders nothing while the list request is pending without a hint", () => {
  read.mockReturnValueOnce(new Promise<Response>(() => {}));
  const { container } = mount();

  expect(fetchCalls).toHaveBeenCalledWith("/api/eformsign-docs/jobs", expect.anything());
  expect(container).toBeEmptyDOMElement();
});

it("removes the reserved notice and records zero when the list resolves empty", async () => {
  rememberLayoutCount(layoutHintKey, 2);
  let finish!: (value: Response) => void;
  read.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  const { container } = mount();
  expect(container.querySelector(noticeSkeleton)).toBeInTheDocument();

  finish(response({ requiresAttention: [] }));
  await waitFor(() => expect(readLayoutCountHint(layoutHintKey)).toBe(0));
  expect(container).toBeEmptyDOMElement();
});

it.each([2, null])("keeps the list query unmounted while disabled with hint %s", (hint) => {
  if (hint !== null) rememberLayoutCount(layoutHintKey, hint);
  const { container } = mount(false, false);

  if (hint === null) {
    expect(container).toBeEmptyDOMElement();
  } else {
    expect(container.querySelector(noticeSkeleton)).toBeInTheDocument();
    expect(screen.queryByText(/문서 처리 실패/)).not.toBeInTheDocument();
  }
  expect(fetchCalls).not.toHaveBeenCalledWith("/api/eformsign-docs/jobs", expect.anything());
  expect(queryClient.getQueryState(["eformsign-docs", "contract-jobs", branchId])).toBeUndefined();
});

async function selectJob(clientName = "김하늘") {
  fireEvent.click(await screen.findByRole("button", { name: /문서 처리 실패 \d건/ }));
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(clientName) }));
  return screen.findByRole("dialog", { name: clientName });
}

describe("browser Back in document jobs", () => {
  function expectLayer(name: string, open: boolean, closeDisabled?: boolean) {
    const call = mockUseBackClosesLayer.mock.calls.findLast(([, close]) => close.name === name);
    if (!call) throw new Error(`No Back hook call for ${name}`);
    expect(call).toEqual(closeDisabled === undefined
      ? [open, expect.any(Function)]
      : [open, expect.any(Function), { closeDisabled }]);
    return call[1];
  }

  it("closes the jobs sheet and returns to its notice", async () => {
    mount();
    expectLayer("closeJobsSheet", false);
    const notice = await screen.findByRole("button", { name: "문서 처리 실패 1건" });
    fireEvent.click(notice);
    const close = expectLayer("closeJobsSheet", true);
    expect(screen.getByRole("dialog", { name: "전자문서 작업" })).toBeVisible();

    act(close);

    expectLayer("closeJobsSheet", false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(notice).toBeVisible();
  });

  it("closes only the selected job pane and shows the jobs list", async () => {
    mount();
    expectLayer("returnToList", false);
    fireEvent.click(await screen.findByRole("button", { name: "문서 처리 실패 1건" }));
    expectLayer("returnToList", false);
    fireEvent.click(await screen.findByRole("button", { name: /김하늘/ }));
    const close = expectLayer("returnToList", true);
    expect(screen.getByRole("dialog", { name: "김하늘" })).toBeVisible();

    act(close);

    expectLayer("returnToList", false);
    expectLayer("closeJobsSheet", true);
    expect(screen.queryByRole("dialog", { name: "김하늘" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "전자문서 작업" })).toBeVisible();
  });

  it("closes only the job confirmation and holds it while the request runs", async () => {
    jobs = [{ ...job, retryable: true }];
    retry.mockReturnValueOnce(new Promise(() => undefined));
    mount();
    const detail = await selectJob();
    expectLayer("cancelJobConfirmation", false, false);
    const retryButton = within(detail).getByRole("button", { name: "재시도" });
    await waitFor(() => expect(retryButton).toBeEnabled());
    fireEvent.click(retryButton);
    const close = expectLayer("cancelJobConfirmation", true, false);
    const title = "이 작업을 재시도할까요?";
    expect(screen.getByRole("dialog", { name: title })).toBeVisible();

    act(close);

    expectLayer("cancelJobConfirmation", false, false);
    expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
    expect(detail).toBeVisible();

    fireEvent.click(retryButton);
    const confirmation = screen.getByRole("dialog", { name: title });
    fireEvent.click(within(confirmation).getByRole("button", { name: "재시도" }));
    expectLayer("cancelJobConfirmation", true, true);
    expect(within(confirmation).getByRole("button", { name: "닫기" })).toBeDisabled();
  });
});

async function manualButton() {
  const button = await screen.findByRole("button", { name: "수동 전송" });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

async function openEditor() {
  fireEvent.click(await manualButton());
  const frame = (await screen.findByTitle("이폼사인 수동 전송")) as HTMLIFrameElement;
  const frameUrl = new URL(frame.src);
  expect(frameUrl.pathname).toBe(RECOVERY_BRIDGE_PATH);
  expect(isRecoveryBridgeNonce(frameUrl.hash.slice(1))).toBe(true);
  const post = jest.spyOn(frame.contentWindow!, "postMessage");
  return { frame, post, nonce: frameUrl.hash.slice(1) };
}

function emit(frame: HTMLIFrameElement, nonce: string, type: string, overrides: MessageEventInit = {}) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow, origin: window.location.origin,
      data: { channel: RECOVERY_BRIDGE_CHANNEL, version: 1, nonce, type },
      ...overrides,
    }));
  });
}

it("opens an accessible list and detail, displays safe job info and restores focus", async () => {
  mount();
  const detail = await selectJob();
  expect(readLayoutCountHint(layoutHintKey)).toBe(1);
  expect(within(detail).getAllByText("서비스 계약서 생성")).toHaveLength(2);
  expect(within(detail).getAllByText("처리 실패")).toHaveLength(2);
  expect(within(detail).getByText("전송 결과를 확인하지 못했어요.")).toBeVisible();
  expect(within(detail).getAllByText("2026.12.30 14:30")).toHaveLength(2);
  expect(within(detail).getByText("3회")).toBeVisible();
  expect(within(detail).queryByRole("button", { name: "재시도" })).toBeNull();
  expect(within(detail).queryByRole("button", { name: "취소하기" })).toBeNull();
  fireEvent.click(within(detail).getByRole("button", { name: "작업 목록으로" }));
  const list = screen.getByRole("dialog", { name: "전자문서 작업" });
  const notice = document.querySelector('[data-slot="job-entry"]');
  fireEvent.click(within(list).getByRole("button", { name: "닫기" }));
  await waitFor(() => expect(notice).toHaveFocus());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("gives the embedded recovery editor the full mobile viewport", async () => {
  mount();
  const detail = await selectJob();
  const { frame } = await openEditor();
  const editor = screen.getByRole("dialog", { name: "전자문서 수동 전송" });

  expect(editor).toHaveStyle({ width: "100%", maxWidth: "none" });
  expect(editor).toHaveClass("fixed", "inset-0", "h-dvh", "max-h-none");
  expect(within(editor).getByTitle("이폼사인 수동 전송")).toBe(frame);
  expect(detail.style.width).toBe("");
  expect(detail.style.maxWidth).toBe("");
});

it("only initializes the bound editor, keeps it through verification failure and refreshes on verified completion", async () => {
  verifyRecovery.mockResolvedValueOnce(response({ code: "RECOVERY_UNAVAILABLE" }, 503));
  const { onContractsChanged } = mount();
  await selectJob();
  const { frame, nonce, post } = await openEditor();
  expect(openRecovery).toHaveBeenCalledTimes(1);
  expect(openRecovery).toHaveBeenCalledWith(expect.objectContaining({ body: undefined, method: "POST" }));
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-forms");
  emit(frame, nonce, "READY", { origin: "https://different.example" });
  emit(frame, nonce, "READY", { source: window });
  emit(frame, "b".repeat(64), "READY");
  emit(frame, nonce, "CHANGED");
  expect(post).not.toHaveBeenCalled();
  expect(verifyRecovery).not.toHaveBeenCalled();
  emit(frame, nonce, "READY");
  emit(frame, nonce, "READY");
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith({
    channel: RECOVERY_BRIDGE_CHANNEL, version: 1, nonce, type: "INIT", ...doc,
  }, window.location.origin);
  emit(frame, nonce, "CHANGED");
  const check = await screen.findByRole("button", { name: "전송 결과 다시 확인" });
  expect(screen.getByTitle("이폼사인 수동 전송")).toBe(frame);
  expect(onContractsChanged).not.toHaveBeenCalled();
  fireEvent.click(check);
  await waitFor(() => expect(onContractsChanged).toHaveBeenCalledTimes(1));
  expect(verifyRecovery).toHaveBeenCalledTimes(2);
  expect(verifyRecovery).toHaveBeenLastCalledWith(expect.objectContaining({ body: '{"claimEpoch":"4"}' }));
  expect(screen.queryByTitle("이폼사인 수동 전송")).toBeNull();
  expect(post).toHaveBeenLastCalledWith({ channel: RECOVERY_BRIDGE_CHANNEL, version: 1, nonce, type: "CLOSE" }, window.location.origin);
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "success" }));
  expect(read.mock.calls.length).toBeGreaterThanOrEqual(3);
});

it("uses server-only verification for verify_only, including a pending result", async () => {
  const { jobId, claimEpoch, claimExpiresAt } = editable();
  openRecovery.mockResolvedValueOnce(response({ jobId, claimEpoch, claimExpiresAt, kind: "verify_only" }));
  verifyRecovery.mockResolvedValueOnce(response({ ...verified, kind: "pending" }));
  const { onContractsChanged } = mount();
  await selectJob();
  fireEvent.click(await manualButton());
  const check = await screen.findByRole("button", { name: "전송 결과 다시 확인" });
  expect(screen.queryByTitle("이폼사인 수동 전송")).toBeNull();
  expect(screen.queryByRole("button", { name: "수동 전송" })).toBeNull();
  expect(onContractsChanged).not.toHaveBeenCalled();
  fireEvent.click(check);
  await waitFor(() => expect(onContractsChanged).toHaveBeenCalledTimes(1));
  expect(openRecovery).toHaveBeenCalledTimes(1);
});

it("initializes compose once under Strict Mode and only confirms via the verification epoch", async () => {
  const claim = compose();
  openRecovery.mockResolvedValueOnce(response(claim));
  verifyRecovery.mockResolvedValueOnce(response({ ...verified, kind: "pending" }));
  const { onContractsChanged } = mount(true);
  await selectJob();
  const { frame, nonce, post } = await openEditor();
  const source = frame.contentWindow;
  const editor = screen.getByRole("dialog", { name: "전자문서 수동 전송" });
  expect(editor).toHaveAccessibleDescription(/편집기가 닫혀요.*작성 내용을 잃을 수 있어요/);
  emit(frame, nonce, "CHANGED");
  emit(frame, nonce, "READY", { source: window });
  expect(post).not.toHaveBeenCalled();
  expect(verifyRecovery).not.toHaveBeenCalled();

  emit(frame, nonce, "READY");
  emit(frame, nonce, "READY");
  expect(post.mock.calls).toEqual([[{
    channel: RECOVERY_BRIDGE_CHANNEL, version: 1, nonce, type: "INIT_COMPOSE", document: claim.document,
  }, window.location.origin]]);
  emit(frame, nonce, "CHANGED", { data: { channel: RECOVERY_BRIDGE_CHANNEL, version: 1, nonce, type: "CHANGED", documentId: "discarded" } });
  expect(verifyRecovery).not.toHaveBeenCalled();
  emit(frame, nonce, "CHANGED");
  emit(frame, nonce, "CHANGED", { source });
  emit(frame, nonce, "READY", { source });
  expect(openRecovery).toHaveBeenCalledTimes(1);
  expect(verifyRecovery).toHaveBeenCalledTimes(1);
  expect(verifyRecovery).toHaveBeenCalledWith(expect.objectContaining({ body: '{"claimEpoch":"4"}' }));
  expect(onContractsChanged).not.toHaveBeenCalled();
  expect(screen.queryByTitle("이폼사인 수동 전송")).toBeNull();
  expect(post.mock.calls).toHaveLength(2);
  expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: "CLOSE" }), window.location.origin);
  fireEvent.click(await screen.findByRole("button", { name: "전송 결과 다시 확인" }));
  await waitFor(() => expect(onContractsChanged).toHaveBeenCalledTimes(1));
});

it("warns before the compose deadline and then closes the editor without issuing verification", async () => {
  jest.useFakeTimers();
  try {
    openRecovery.mockImplementationOnce(() => response(compose(120_000)));
    mount();
    await selectJob();
    const { frame, nonce, post } = await openEditor();
    emit(frame, nonce, "READY");
    expect(screen.queryByText(/편집 시간이 1분 이하/)).toBeNull();
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByText(/편집 시간이 1분 이하/)).toBeVisible();
    expect(screen.getByTitle("이폼사인 수동 전송")).toBe(frame);
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(screen.queryByTitle("이폼사인 수동 전송")).toBeNull();
    expect(screen.getByText(/사용 시간이 지났어요/)).toBeVisible();
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: "CLOSE" }), window.location.origin);
    expect(verifyRecovery).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it("closes compose before sending without verification or a replay", async () => {
  openRecovery.mockResolvedValueOnce(response(compose()));
  const { onContractsChanged } = mount();
  await selectJob();
  const { frame, nonce, post } = await openEditor();
  const source = frame.contentWindow;
  emit(frame, nonce, "READY");
  fireEvent.click(screen.getByRole("button", { name: "편집기 닫기" }));
  emit(frame, nonce, "READY", { source });
  emit(frame, nonce, "CHANGED", { source });
  await waitFor(() => expect(screen.queryByTitle("이폼사인 수동 전송")).toBeNull());
  expect(post.mock.calls.map(([message]) => message.type)).toEqual(["INIT_COMPOSE", "CLOSE"]);
  expect(openRecovery).toHaveBeenCalledTimes(1);
  expect(verifyRecovery).not.toHaveBeenCalled();
  expect(onContractsChanged).not.toHaveBeenCalled();
});

it.each([
  ["legacy", { recoveryPresentation: "legacy" }, /PC의 전자문서 작업/],
  ["unknown", { recoveryPresentation: undefined }, /PC의 전자문서 작업/],
  ["claimed", { claimed: true, retryable: true, cancellable: true }, /수동 처리 중인 작업/],
] as const)("guards %s jobs and gives guidance", async (_label, fields, message) => {
  jobs = [{ ...job, ...fields }];
  mount();
  const detail = await selectJob();
  expect(within(detail).getByText(message)).toBeVisible();
  expect(within(detail).queryByRole("button", { name: "수동 전송" })).toBeNull();
  expect(within(detail).queryByRole("button", { name: "재시도" })).toBeNull();
  expect(within(detail).queryByRole("button", { name: "취소하기" })).toBeNull();
  expect(openRecovery).not.toHaveBeenCalled();
});

it.each([
  ["retry", "재시도", "이 작업을 재시도할까요?", "재시도", { jobId: otherJobId, status: "queued" }],
  ["cancel", "취소하기", "이 작업을 취소할까요?", "작업 취소", { jobId, outcome: "cancelled" }],
] as const)("confirms and submits %s once before refreshing", async (command, label, title, confirmation, result) => {
  jobs = [{ ...job, recoveryKind: "manual_send", retryable: true, cancellable: true }];
  let finish!: (value: Response) => void;
  const handler = command === "retry" ? retry : cancel;
  handler.mockReturnValue(new Promise<Response>(resolve => { finish = resolve; }));
  mount();
  const detail = await selectJob();
  const button = within(detail).getByRole("button", { name: label });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  const modal = await screen.findByRole("dialog", { name: title });
  expect(handler).not.toHaveBeenCalled();
  const confirm = within(modal).getByRole("button", { name: confirmation });
  act(() => { confirm.click(); confirm.click(); });
  expect(handler).toHaveBeenCalledTimes(1);
  read.mockReturnValueOnce(new Promise<Response>(() => {}));
  await act(async () => finish(response(result)));
  await screen.findByText("확인이 필요한 계약서 작업이 없어요.");
  expect(readLayoutCountHint(layoutHintKey)).toBe(0);
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "success" }));
});

it("recovers from list errors and clears stale selections on visibility refresh", async () => {
  read.mockResolvedValueOnce(response({ code: "RECOVERY_UNAVAILABLE" }, 503));
  mount();
  const alert = await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: /문서 처리 실패/ })).toBeNull();
  fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
  await selectJob();
  jobs = [{ ...job, jobId: otherJobId, clientName: "다른 고객" }];
  fireEvent(document, new Event("visibilitychange"));
  expect(await screen.findByRole("dialog", { name: "전자문서 작업" })).toBeVisible();
  expect(screen.queryByText("김하늘")).toBeNull();
  expect(screen.getByRole("button", { name: /다른 고객/ })).toBeVisible();
});

it("dismisses a session on branch change and drops late messages and verify responses", async () => {
  let finish!: (value: Response) => void;
  verifyRecovery.mockReturnValue(new Promise<Response>(resolve => { finish = resolve; }));
  const { onContractsChanged } = mount();
  await selectJob();
  const { frame, nonce, post } = await openEditor();
  emit(frame, nonce, "READY");
  emit(frame, nonce, "CHANGED");
  emit(frame, nonce, "CHANGED");
  expect(verifyRecovery).toHaveBeenCalledTimes(1);
  const frameSource = frame.contentWindow;
  document.cookie = "selected_branch_id=different; path=/";
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(verifyRecovery.mock.calls[0][0].signal.aborted).toBe(true);
  expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: "CLOSE" }), window.location.origin);
  emit(frame, nonce, "CHANGED", { source: frameSource });
  await act(async () => finish(response(verified)));
  expect(verifyRecovery).toHaveBeenCalledTimes(1);
  expect(onContractsChanged).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});

it("closes an expired editor and ignores callbacks afterward", async () => {
  const claim = { ...editable(), claimExpiresAt: new Date(Date.now() + 600_000).toISOString() };
  openRecovery.mockResolvedValueOnce(response(claim));
  mount();
  await selectJob();
  const { frame, nonce } = await openEditor();
  emit(frame, nonce, "READY");
  const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse(claim.claimExpiresAt) + 1);
  fireEvent.focus(window);
  now.mockRestore();
  expect(screen.queryByTitle("이폼사인 수동 전송")).toBeNull();
  expect(screen.getByText(/사용 시간이 지났어요/)).toBeVisible();
  emit(frame, nonce, "CHANGED");
  expect(verifyRecovery).not.toHaveBeenCalled();
});

it("tears down the editor when verification says its claim is stale", async () => {
  verifyRecovery.mockResolvedValueOnce(response({ code: "RECOVERY_STALE" }, 409));
  const { onContractsChanged } = mount();
  await selectJob();
  const { frame, nonce, post } = await openEditor();
  emit(frame, nonce, "READY");
  emit(frame, nonce, "CHANGED");
  expect(await screen.findByText(/작업 상태가 바뀌었어요/)).toBeVisible();
  expect(screen.queryByTitle("이폼사인 수동 전송")).toBeNull();
  expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: "CLOSE" }), window.location.origin);
  expect(onContractsChanged).not.toHaveBeenCalled();
});

it("keeps the bound editor until the verification response even if a refresh drops the row", async () => {
  let finish!: (value: Response) => void;
  verifyRecovery.mockReturnValue(new Promise<Response>(resolve => { finish = resolve; }));
  const { onContractsChanged } = mount();
  await selectJob();
  const { frame, nonce } = await openEditor();
  emit(frame, nonce, "READY");
  emit(frame, nonce, "CHANGED");
  jobs = [];
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(queryClient.getQueryData(["eformsign-docs", "contract-jobs", branchId])).toEqual([]));
  expect(screen.getByTitle("이폼사인 수동 전송")).toBe(frame);
  await act(async () => finish(response(verified)));
  expect(screen.queryByTitle("이폼사인 수동 전송")).toBeNull();
  expect(onContractsChanged).toHaveBeenCalledTimes(1);
});
