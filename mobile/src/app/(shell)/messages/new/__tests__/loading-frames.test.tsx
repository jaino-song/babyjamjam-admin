import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { createProblemDetails } from "@babyjamjam/shared";

import NewMessagePage from "../page";

// Every list the page waits on is a deferred fixture: nothing resolves until the test says so.
const mockApiPost = jest.fn();
const mockDuplicateCheck = jest.fn();
const mockApiGet = jest.fn();
const mockUseSystemTemplate = jest.fn();
const mockUseSystemTemplates = jest.fn();
let mockSearchParams = new URLSearchParams();
let mockClients: unknown[] = [];
let mockBankPromise: Promise<unknown> = Promise.resolve([]);
let mockVoucherPromise: Promise<unknown> = Promise.resolve([]);

const SYSTEM_TEMPLATE_KEYS = [
  "GREETING", "INFO", "PRICE_INFO", "REMINDER", "SERVICE_INFO", "SURVEY", "THANKS", "CONTRACT_REMINDER",
] as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", { configurable: true, value: () => false });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: () => undefined });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { configurable: true, value: () => undefined });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: () => undefined });
});

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useSearchParams: () => mockSearchParams,
  usePathname: () => "/messages/new",
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "user-1", role: "user", branchRole: "manager", branchId: "branch-a" },
    isPending: false, isLoading: false, isFetching: false, isError: false,
  }),
}));

jest.mock("@/features/system-templates/hooks", () => ({
  useSystemTemplate: (key: string) => mockUseSystemTemplate(key),
  useSystemTemplates: () => mockUseSystemTemplates(),
}));

jest.mock("@/hooks/useClients", () => ({
  useAllClients: () => ({ data: mockClients, isLoading: false }),
}));

// The real query hooks for the price lists, with only the network replaced by deferred promises.
jest.mock("@/hooks", () => {
  const { useQuery } = jest.requireActual("@tanstack/react-query");
  return {
    useBankAccountInfos: () => useQuery({ queryKey: ["bank-account-infos"], queryFn: () => mockBankPromise }),
    useVoucherPriceInfos: (type: string, year: number) => useQuery({
      queryKey: ["voucher-price-infos", type, year],
      queryFn: () => mockVoucherPromise,
      enabled: Boolean(type),
    }),
  };
});

jest.mock("@/lib/api/client", () => ({
  api: {
    get: (...args: unknown[]) => mockApiGet(...args),
    post: jest.fn((url: string, payload: unknown, config: unknown) => url === "/message-deliveries/sms/duplicate-check"
      ? mockDuplicateCheck(url, payload, config)
      : mockApiPost(url, payload, config)),
  },
}));

jest.mock("@/app/(shell)/messages/MessagesPermissionGuard", () => ({
  useMessagesPermissionGuard: () => ({ isLoading: false, needsSenderApproval: false }),
}));

function readyTemplate(key: string, content: string) {
  return {
    branchId: "branch-a",
    data: {
      id: `${key}-branch-a`, templateKey: key, name: `${key} 지점 템플릿`, content,
      requiredVariables: [], customVariables: [], updatedAt: "2026-09-13T00:00:00.000Z",
    },
    isError: false, isFetching: false, isLoading: false, isSuccess: true,
  };
}

function renderPage(options: { onMutate?: () => Promise<void>; staleTemplateList?: unknown[]; freshTemplateList?: unknown[] } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false, onMutate: options.onMutate }, queries: { retry: false, refetchOnReconnect: false } },
  });
  // A list cached from an earlier visit that is already stale, so opening the page refreshes it.
  if (options.staleTemplateList) {
    queryClient.setQueryData(["message-templates", "list"], options.staleTemplateList, { updatedAt: 0 });
  }
  // A list cached a moment ago: opening the page does not refresh it, so any refresh starts later.
  if (options.freshTemplateList) {
    queryClient.setQueryData(["message-templates", "list"], options.freshTemplateList, { updatedAt: Date.now() });
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <NewMessagePage />
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

async function addManualRecipient() {
  const receiverInput = screen.getByLabelText(/휴대 전화번호/);
  fireEvent.focus(receiverInput);
  fireEvent.change(receiverInput, { target: { value: "010-1234-5678" } });
  fireEvent.keyDown(receiverInput, { key: "Enter" });
  await waitFor(() => expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument());
}

// Runs only promise continuations: no timer fires, so query observers and React have not caught up.
const drainMicrotasks = async () => { for (let i = 0; i < 50; i += 1) await Promise.resolve(); };
const sendButton = () => screen.getByRole("button", { name: "즉시 발송" });
const bodyField = () => screen.getByLabelText("메시지 본문") as HTMLTextAreaElement;
const templateMessage = () => document.getElementById("template-select-message");
const expectNothingSent = () => {
  expect(mockApiPost).not.toHaveBeenCalled();
  expect(mockDuplicateCheck).not.toHaveBeenCalled();
};

afterEach(() => {
  onlineManager.setOnline(true);
});

beforeEach(() => {
  jest.clearAllMocks();
  mockSearchParams = new URLSearchParams();
  mockClients = [];
  mockBankPromise = Promise.resolve([]);
  mockVoucherPromise = Promise.resolve([]);
  mockApiGet.mockReset();
  mockUseSystemTemplates.mockReturnValue({ data: [], isSuccess: true, isLoading: false, isFetching: false, isError: false });
  const queries: Record<string, ReturnType<typeof readyTemplate>> = {};
  SYSTEM_TEMPLATE_KEYS.forEach((key) => { queries[key] = readyTemplate(key, `${key} 기본 문구`); });
  queries.PRICE_INFO = readyTemplate(
    "PRICE_INFO",
    "{{name}} 산모님\n출퇴근 {{weeks}}주 (평일기준 {{duration}}일)\n{{type}}\n총 {{fullPrice}}원\n{{bankName}} {{accNum}}",
  );
  mockUseSystemTemplate.mockImplementation((key: string) => queries[key]);
  mockDuplicateCheck.mockResolvedValue({ data: {
    checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current",
  } });
  mockApiPost.mockResolvedValue({
    data: {
      provider: "aligo_sms", triggerType: "immediate",
      request: { receiver: "010-1234-5678", msgType: "SMS", testMode: false },
      result: { resultCode: 1, message: "accepted", successCount: 1, errorCount: 0 },
    },
  });
});

describe("messages/new: 지점 템플릿으로 보내기 (template=…)", () => {
  const BRANCH_A = { id: "8", name: "지점 안내 A", content: "A 지점 본문입니다.", updatedAt: "2026-12-01T00:00:00.000Z" };

  it("waits only for the chosen template name and its body, keeps the recipient, and locks sending until it resolves", async () => {
    const list = deferred<unknown>();
    mockApiGet.mockReturnValue(list.promise);
    mockSearchParams = new URLSearchParams({ template: "8" });
    renderPage();

    // Frame that stays: labels, the recipient field, the body field and the send button.
    expect(screen.getByText("템플릿 선택")).toBeInTheDocument();
    expect(screen.getByText("메시지 본문")).toBeInTheDocument();
    await addManualRecipient();
    const select = screen.getByRole("combobox", { name: /템플릿 선택/ });
    const field = bodyField();

    // Waiting slots: the name and the body — not "직접 작성", and no empty body shown as if it were final.
    expect(select).toHaveAttribute("aria-busy", "true");
    expect(select).not.toHaveTextContent("직접 작성");
    expect(select.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "템플릿을 불러오는 중" })).toHaveClass("sr-only");
    expect(document.querySelector('[data-slot="message-body-pending"]')).toBeInTheDocument();
    expect(field).toHaveValue("");
    // The field is a child of the body frame, so its name extends the frame's full path.
    const frame = document.querySelector('[data-slot="message-body-frame"]') as HTMLElement;
    const messageField = document.querySelector('[data-slot="message-field"]') as HTMLElement;
    expect(frame.parentElement).toBeTruthy();
    expect(messageField.parentElement).toBe(frame);
    expect(messageField.getAttribute("data-component")).toBe(`${frame.getAttribute("data-component")}_field`);
    expect(screen.getByRole("button", { name: "복사" })).toBeDisabled();

    // Pressing send while waiting changes nothing outside the template field's own message.
    fireEvent.click(sendButton());
    expectNothingSent();
    expect(templateMessage()).toHaveTextContent("템플릿을 불러오는 중이에요");
    expect(templateMessage()).not.toHaveTextContent("직접 발송할 수 없습니다");
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();

    await act(async () => { list.resolve({ data: [BRANCH_A] }); });

    // Same field, same body element, now with the real values.
    await waitFor(() => expect(bodyField()).toHaveValue("A 지점 본문입니다."));
    expect(bodyField()).toBe(field);
    expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toBe(select);
    expect(select).not.toHaveAttribute("aria-busy");
    expect(select).toHaveTextContent("지점 안내 A");
    expect(document.querySelector('[data-slot="message-body-pending"]')).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "템플릿을 불러오는 중" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "복사" })).toBeEnabled();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
    expect(templateMessage()).toBeEmptyDOMElement();
    expectNothingSent();

    // Eligible: one duplicate check and one send for the branch template, with the loaded body.
    expect(sendButton()).toBeEnabled();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
    expect(mockApiPost).toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.objectContaining({
        receiver: "010-1234-5678",
        message: "A 지점 본문입니다.",
        templateRef: { kind: "branch", id: "8" },
      }),
      { params: { expectedBranchId: "branch-a" } },
    );
  });

  it("keeps what the user already typed when the template arrives", async () => {
    const list = deferred<unknown>();
    mockApiGet.mockReturnValue(list.promise);
    mockSearchParams = new URLSearchParams({ template: "8" });
    renderPage();
    await addManualRecipient();

    fireEvent.change(bodyField(), { target: { value: "먼저 직접 쓴 문구" } });
    // The user's own words are the body now; nothing waits in its place.
    expect(document.querySelector('[data-slot="message-body-pending"]')).not.toBeInTheDocument();
    expect(bodyField()).toHaveValue("먼저 직접 쓴 문구");
    fireEvent.click(sendButton());
    expectNothingSent();

    await act(async () => { list.resolve({ data: [BRANCH_A] }); });
    await waitFor(() => expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("지점 안내 A"));
    expect(bodyField()).toHaveValue("먼저 직접 쓴 문구");
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost).toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.objectContaining({ message: "먼저 직접 쓴 문구", templateRef: { kind: "branch", id: "8" } }),
      expect.anything(),
    );
  });

  it("cannot send an id that the loaded list does not contain, and never falls back to a default", async () => {
    const list = deferred<unknown>();
    mockApiGet.mockReturnValue(list.promise);
    mockSearchParams = new URLSearchParams({ template: "9" });
    renderPage();
    await addManualRecipient();
    fireEvent.click(sendButton());
    expectNothingSent();
    expect(templateMessage()).toHaveTextContent("템플릿을 불러오는 중이에요");

    await act(async () => { list.resolve({ data: [BRANCH_A] }); });
    await waitFor(() => expect(document.querySelector('[data-slot="message-body-pending"]')).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).not.toHaveAttribute("aria-busy");
    fireEvent.click(sendButton());
    expect(templateMessage()).toHaveTextContent("이 템플릿은 직접 발송할 수 없습니다.");
    expect(bodyField()).not.toHaveValue("A 지점 본문입니다.");
    expectNothingSent();
  });

  it("shows a missing id as its own unresolved choice, never as 직접 작성", async () => {
    mockApiGet.mockResolvedValue({ data: [BRANCH_A] });
    mockSearchParams = new URLSearchParams({ template: "9" });
    renderPage();
    await addManualRecipient();
    const select = screen.getByRole("combobox", { name: /템플릿 선택/ });
    await waitFor(() => expect(select).not.toHaveAttribute("aria-busy"));
    expect(select).not.toHaveTextContent("직접 작성");
    expect(select).toHaveTextContent("템플릿 선택");
    fireEvent.click(sendButton());
    expect(templateMessage()).toHaveTextContent("이 템플릿은 직접 발송할 수 없습니다.");
    expectNothingSent();
  });

  it("locks a cached branch template while its list refresh runs or fails, keeps the choice visible, and sends after retry", async () => {
    const refresh = deferred<unknown>();
    const retry = deferred<unknown>();
    mockApiGet
      .mockResolvedValueOnce({ data: [BRANCH_A] })
      .mockReturnValueOnce(refresh.promise)
      .mockReturnValueOnce(retry.promise);
    mockSearchParams = new URLSearchParams({ template: "8" });
    const { queryClient } = renderPage();
    await addManualRecipient();
    await waitFor(() => expect(bodyField()).toHaveValue("A 지점 본문입니다."));
    const select = screen.getByRole("combobox", { name: /템플릿 선택/ });
    expect(select).toHaveTextContent("지점 안내 A");

    // Refresh in flight: the cached choice stays visible but cannot send.
    let refreshing!: Promise<unknown>;
    act(() => { refreshing = queryClient.refetchQueries({ queryKey: ["message-templates", "list"] }); });
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(2));
    fireEvent.click(sendButton());
    expect(templateMessage()).toHaveTextContent("템플릿을 불러오는 중이에요");
    expectNothingSent();

    // Refresh failed: cached template 8 must not reach duplicate check or send.
    await act(async () => { refresh.reject(new Error("boom")); await refreshing; });
    expect(await screen.findByText("지점 템플릿을 새로 불러오지 못했어요")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toBe(select);
    expect(select).toHaveTextContent("지점 안내 A");
    expect(select).not.toHaveTextContent("직접 작성");
    fireEvent.click(sendButton());
    expect(templateMessage()).toHaveTextContent("템플릿을 새로 불러오지 못했어요");
    expectNothingSent();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(3));
    await act(async () => { retry.resolve({ data: [BRANCH_A] }); });
    await waitFor(() => expect(screen.queryByText("지점 템플릿을 새로 불러오지 못했어요")).not.toBeInTheDocument());
    expectNothingSent();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost).toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.objectContaining({ message: "A 지점 본문입니다.", templateRef: { kind: "branch", id: "8" } }),
      expect.anything(),
    );
  });

  async function renderCachedBranchTemplate(options: { onMutate?: () => Promise<void> } = {}) {
    const refresh = deferred<unknown>();
    const retry = deferred<unknown>();
    mockApiGet
      .mockResolvedValueOnce({ data: [BRANCH_A] })
      .mockReturnValueOnce(refresh.promise)
      .mockReturnValueOnce(retry.promise);
    mockSearchParams = new URLSearchParams({ template: "8" });
    const { queryClient } = renderPage(options);
    await addManualRecipient();
    await waitFor(() => expect(bodyField()).toHaveValue("A 지점 본문입니다."));
    const listState = () => queryClient.getQueryState(["message-templates", "list"]);
    // Starts and fails the refresh in one synchronous-then-microtask run, so the query is in `error`
    // while React has rendered neither the refresh nor its failure: query observers are notified on
    // a later timer, after these microtasks.
    const failRefreshBeforeRender = async () => {
      const refreshing = queryClient.refetchQueries({ queryKey: ["message-templates", "list"] });
      expect(mockApiGet).toHaveBeenCalledTimes(2);
      refresh.reject(new Error("boom"));
      await refreshing;
      expect(listState()?.status).toBe("error");
      expect(screen.queryByText("지점 템플릿을 새로 불러오지 못했어요")).not.toBeInTheDocument();
    };
    const startRetry = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "다시 시도" }));
      await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(3));
    };
    const recover = async () => {
      await startRetry();
      await act(async () => { retry.resolve({ data: [BRANCH_A] }); });
      await waitFor(() => expect(screen.queryByText("지점 템플릿을 새로 불러오지 못했어요")).not.toBeInTheDocument());
      expect(mockApiPost).not.toHaveBeenCalled();
    };
    const failRefresh = async () => {
      let refreshing!: Promise<unknown>;
      act(() => { refreshing = queryClient.refetchQueries({ queryKey: ["message-templates", "list"] }); });
      await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(2));
      await act(async () => { refresh.reject(new Error("boom")); await refreshing; });
      expect(await screen.findByText("지점 템플릿을 새로 불러오지 못했어요")).toBeInTheDocument();
    };
    // Starts a refresh of the successful cache and leaves it in flight: the query is success/fetching.
    const startRefresh = async () => {
      act(() => { void queryClient.refetchQueries({ queryKey: ["message-templates", "list"] }); });
      await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(2));
    };
    const resolveRefresh = async () => {
      await act(async () => { refresh.resolve({ data: [BRANCH_A] }); });
      await waitFor(() => expect(listState()?.fetchStatus).toBe("idle"));
    };
    return { failRefresh, failRefreshBeforeRender, startRetry, recover, startRefresh, resolveRefresh, listState };
  }

  it("does not send the cached body when the list refresh fails while the duplicate check is pending", async () => {
    const check = deferred<unknown>();
    mockDuplicateCheck.mockReturnValueOnce(check.promise);
    const { failRefresh } = await renderCachedBranchTemplate();

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    await failRefresh();

    await act(async () => {
      check.resolve({ data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current" } });
    });
    await waitFor(() => expect(templateMessage()).toHaveTextContent("템플릿을 새로 불러오지 못했어요"));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
    expect(bodyField()).toHaveValue("A 지점 본문입니다.");
  });

  it("does not send the cached body when the list refresh fails while the duplicate confirmation is open", async () => {
    mockDuplicateCheck.mockResolvedValueOnce({ data: {
      checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current",
    } });
    const { failRefresh } = await renderCachedBranchTemplate();

    fireEvent.click(sendButton());
    await screen.findByRole("dialog", { name: "중복 발송을 확인해 주세요" });
    await failRefresh();

    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "확인 후 발송" }));
    await waitFor(() => expect(templateMessage()).toHaveTextContent("템플릿을 새로 불러오지 못했어요"));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
    expect(bodyField()).toHaveValue("A 지점 본문입니다.");
  });

  it("does not send when the list fails before React renders it while the duplicate check completes, and sends once after recovery", async () => {
    const check = deferred<unknown>();
    mockDuplicateCheck.mockReturnValueOnce(check.promise);
    const { failRefreshBeforeRender, recover } = await renderCachedBranchTemplate();

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    await failRefreshBeforeRender();

    // Completes the check and lets only microtasks run: the error is still unrendered when the page decides.
    check.resolve({ data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current" } });
    await drainMicrotasks();
    expect(screen.queryByText("지점 템플릿을 새로 불러오지 못했어요")).not.toBeInTheDocument();
    expect(mockApiPost).not.toHaveBeenCalled();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(templateMessage()).toHaveTextContent("템플릿을 새로 불러오지 못했어요"));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
    expect(bodyField()).toHaveValue("A 지점 본문입니다.");

    await recover();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost).toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.objectContaining({ message: "A 지점 본문입니다.", templateRef: { kind: "branch", id: "8" } }),
      expect.anything(),
    );
  });

  it("does not send when the list fails before React renders it while the duplicate confirmation is approved, and sends once after recovery", async () => {
    mockDuplicateCheck.mockResolvedValue({ data: {
      checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current",
    } });
    const { failRefreshBeforeRender, recover } = await renderCachedBranchTemplate();

    fireEvent.click(sendButton());
    await screen.findByRole("dialog", { name: "중복 발송을 확인해 주세요" });
    await failRefreshBeforeRender();

    // Approving in the same tick, before the error has rendered.
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "확인 후 발송" }));
    await drainMicrotasks();
    expect(mockApiPost).not.toHaveBeenCalled();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(templateMessage()).toHaveTextContent("템플릿을 새로 불러오지 못했어요"));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
    expect(bodyField()).toHaveValue("A 지점 본문입니다.");

    await recover();
    fireEvent.click(sendButton());
    fireEvent.click(within(await screen.findByRole("dialog", { name: "중복 발송을 확인해 주세요" })).getByRole("button", { name: "확인 후 발송" }));
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
  });

  it("does not post when the refresh starts after the send is accepted but before the mutation runs, and keeps the retry open", async () => {
    const gate = deferred<void>();
    const { failRefresh, recover } = await renderCachedBranchTemplate({ onMutate: () => gate.promise });

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    // The mutation is accepted by the page but parked in onMutate: its function has not run yet.
    await act(async () => { await Promise.resolve(); });
    expect(mockApiPost).not.toHaveBeenCalled();
    await failRefresh();

    await act(async () => { gate.resolve(); });
    await waitFor(() => expect(templateMessage()).toHaveTextContent("템플릿을 새로 불러오지 못했어요"));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
    expect(bodyField()).toHaveValue("A 지점 본문입니다.");

    await recover();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockDuplicateCheck).toHaveBeenCalledTimes(2);
  });

  it("does not post when the retry is still in flight at mutation entry, and sends once the retry settles", async () => {
    const gate = deferred<void>();
    const { failRefresh, startRetry, recover } = await renderCachedBranchTemplate({ onMutate: () => gate.promise });

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    expect(mockApiPost).not.toHaveBeenCalled();
    await failRefresh();
    // The retry starts and has not settled when the parked mutation is released.
    await startRetry();
    expect(mockApiPost).not.toHaveBeenCalled();

    await act(async () => { gate.resolve(); });
    await waitFor(() => expect(templateMessage()).toHaveTextContent("템플릿을"));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockApiGet).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
    expect(bodyField()).toHaveValue("A 지점 본문입니다.");

    await recover();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
  });

  it("does not post when a refresh of a successful list is still in flight at mutation entry, and sends once it settles", async () => {
    const gate = deferred<void>();
    const { startRefresh, resolveRefresh, listState } = await renderCachedBranchTemplate({ onMutate: () => gate.promise });

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    expect(mockApiPost).not.toHaveBeenCalled();
    await startRefresh();
    // The cache still holds a success, but a refresh is in flight when the parked mutation is released.
    expect(listState()?.status).toBe("success");
    expect(listState()?.fetchStatus).toBe("fetching");

    await act(async () => { gate.resolve(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(listState()?.status).toBe("success");
    expect(listState()?.fetchStatus).toBe("fetching");
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
    expect(bodyField()).toHaveValue("A 지점 본문입니다.");

    await resolveRefresh();
    expect(mockApiPost).not.toHaveBeenCalled();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
  });

  it("ends in a retryable failure that still cannot send, then resolves on retry", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    mockApiGet.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mockSearchParams = new URLSearchParams({ template: "8" });
    renderPage();
    await addManualRecipient();

    await act(async () => { first.reject(new Error("boom")); });
    expect(await screen.findByText("지점 템플릿을 새로 불러오지 못했어요")).toBeInTheDocument();
    expect(document.querySelector('[data-slot="message-body-pending"]')).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).not.toHaveAttribute("aria-busy");
    fireEvent.click(sendButton());
    expect(templateMessage()).toHaveTextContent("이 템플릿은 직접 발송할 수 없습니다.");
    expectNothingSent();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(2));
    await act(async () => { second.resolve({ data: [BRANCH_A] }); });
    await waitFor(() => expect(bodyField()).toHaveValue("A 지점 본문입니다."));
    expectNothingSent();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
  });

  describe("a template with variables resolving after the recipient frame is drawn", () => {
    const WITH_NAME = {
      id: "8", name: "지점 안내 A", content: "{{name}} 산모님 {{memo}} 안내", updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const NAME_ONLY = { ...WITH_NAME, content: "{{name}} 산모님 안내" };
    const CLIENT = { id: 7, name: "박서연", phone: "01077778888", address: "인천 연수구" };

    it("keeps the focused receiver control, the name slot and the variables viewport in place when the name and variable rows arrive", async () => {
      const list = deferred<unknown>();
      mockApiGet.mockReturnValue(list.promise);
      mockSearchParams = new URLSearchParams({ template: "8" });
      renderPage();

      const receiver = document.getElementById("receiver") as HTMLElement;
      act(() => { receiver.focus(); });
      expect(document.activeElement).toBe(receiver);
      const slot = document.querySelector('[data-slot="template-name-slot"]') as HTMLElement;
      const viewport = document.querySelector('[data-slot="template-fields-viewport"]') as HTMLElement;
      const frame = document.querySelector('[data-slot="message-body-frame"]') as HTMLElement;
      expect(slot.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
      // The control wrapper carries its own slot, matching its class, besides the slot of its parent.
      const slotControl = slot.querySelector('[data-slot="template-name-slot-control"]');
      expect(slotControl).toBeInTheDocument();
      expect(slotControl!.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
      expect(viewport).toBeInTheDocument();
      const frameOrder = (name: Element | null) => [name, receiver, viewport, frame];
      const documentOrder = (nodes: (Element | null)[]) => nodes.every((node, i) => i === 0
        || Boolean(nodes[i - 1]!.compareDocumentPosition(node!) & Node.DOCUMENT_POSITION_FOLLOWING));
      expect(documentOrder(frameOrder(slot))).toBe(true);

      await act(async () => { list.resolve({ data: [WITH_NAME] }); });
      await waitFor(() => expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("지점 안내 A"));

      // The same receiver node is still mounted and focused; the name row took the slot's place above it.
      expect(document.getElementById("receiver")).toBe(receiver);
      expect(document.activeElement).toBe(receiver);
      expect(document.querySelector('[data-slot="template-name-slot"]')).not.toBeInTheDocument();
      const nameInput = document.getElementById("recipient-name");
      expect(nameInput).toBeInTheDocument();
      expect(documentOrder(frameOrder(nameInput))).toBe(true);
      // The variable rows fill the viewport that was already there; the body frame never moved.
      expect(document.querySelector('[data-slot="template-fields-viewport"]')).toBe(viewport);
      expect(viewport.querySelector('[data-template-variable-key="memo"]')).toBeInTheDocument();
      expect(document.querySelector('[data-slot="message-body-frame"]')).toBe(frame);
    });

    it("keeps the same slot for a template without a name variable instead of collapsing it", async () => {
      const list = deferred<unknown>();
      mockApiGet.mockReturnValue(list.promise);
      mockSearchParams = new URLSearchParams({ template: "8" });
      renderPage();
      const receiver = document.getElementById("receiver");
      const slot = document.querySelector('[data-slot="template-name-slot"]');

      await act(async () => { list.resolve({ data: [{ ...WITH_NAME, content: "문구만 있어요" }] }); });
      await waitFor(() => expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("지점 안내 A"));
      expect(document.getElementById("receiver")).toBe(receiver);
      expect(document.querySelector('[data-slot="template-name-slot"]')).toBe(slot);
      expect(slot!.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
    });

    it("keeps the receiver control mounted and focused when a refresh of a cached list without a name adds the name row", async () => {
      const refresh = deferred<unknown>();
      mockApiGet.mockReturnValue(refresh.promise);
      mockSearchParams = new URLSearchParams({ template: "8" });
      renderPage({ staleTemplateList: [{ ...WITH_NAME, content: "문구만 있어요" }] });

      // The cached template shows at once, while the refresh behind it is still in flight.
      await waitFor(() => expect(bodyField()).toHaveValue("문구만 있어요"));
      expect(mockApiGet).toHaveBeenCalledTimes(1);
      const receiver = document.getElementById("receiver") as HTMLElement;
      act(() => { receiver.focus(); });
      const slot = document.querySelector('[data-slot="template-name-slot"]') as HTMLElement;
      const viewport = document.querySelector('[data-slot="template-fields-viewport"]') as HTMLElement;
      const frame = document.querySelector('[data-slot="message-body-frame"]') as HTMLElement;
      expect(slot).toBeInTheDocument();
      expect(viewport).toBeInTheDocument();

      await act(async () => { refresh.resolve({ data: [WITH_NAME] }); });
      await waitFor(() => expect(document.getElementById("recipient-name")).toBeInTheDocument());

      expect(document.getElementById("receiver")).toBe(receiver);
      expect(document.activeElement).toBe(receiver);
      expect(document.querySelector('[data-slot="template-name-slot"]')).not.toBeInTheDocument();
      expect(document.querySelector('[data-slot="template-fields-viewport"]')).toBe(viewport);
      expect(viewport.querySelector('[data-template-variable-key="memo"]')).toBeInTheDocument();
      expect(document.querySelector('[data-slot="message-body-frame"]')).toBe(frame);
    });

    it("does not send a removed saved recipient's name to a different recipient added by phone while the template loads", async () => {
      const list = deferred<unknown>();
      mockApiGet.mockReturnValue(list.promise);
      mockClients = [CLIENT];
      mockSearchParams = new URLSearchParams({ template: "8" });
      renderPage();

      const receiver = screen.getByLabelText(/휴대 전화번호/);
      fireEvent.focus(receiver);
      fireEvent.change(receiver, { target: { value: CLIENT.name } });
      fireEvent.click(await screen.findByText(CLIENT.name));
      fireEvent.click(await screen.findByRole("button", { name: `${CLIENT.name} 수신자 제거` }));
      await addManualRecipient();

      await act(async () => { list.resolve({ data: [NAME_ONLY] }); });
      await waitFor(() => expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("지점 안내 A"));
      expect(document.getElementById("recipient-name")).toHaveValue("");
      expect(bodyField().value).not.toContain(CLIENT.name);

      fireEvent.click(sendButton());
      expectNothingSent();
    });

    it("fills the name of the saved recipient who is still there when the template resolves", async () => {
      const list = deferred<unknown>();
      mockApiGet.mockReturnValue(list.promise);
      mockClients = [CLIENT];
      mockSearchParams = new URLSearchParams({ template: "8" });
      renderPage();

      const receiver = screen.getByLabelText(/휴대 전화번호/);
      fireEvent.focus(receiver);
      fireEvent.change(receiver, { target: { value: CLIENT.name } });
      fireEvent.click(await screen.findByText(CLIENT.name));
      await screen.findByRole("button", { name: `${CLIENT.name} 수신자 제거` });

      await act(async () => { list.resolve({ data: [NAME_ONLY] }); });
      await waitFor(() => expect(bodyField()).toHaveValue(`${CLIENT.name} 산모님 안내`));
      fireEvent.click(sendButton());
      await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({ message: `${CLIENT.name} 산모님 안내`, clientId: 7 }),
        expect.anything(),
      );
    });

    it("keeps the typed draft and the chosen name when a saved recipient is picked while the template loads", async () => {
      const list = deferred<unknown>();
      mockApiGet.mockReturnValue(list.promise);
      mockClients = [CLIENT];
      mockSearchParams = new URLSearchParams({ template: "8" });
      renderPage();

      fireEvent.change(bodyField(), { target: { value: "먼저 직접 쓴 문구" } });
      const receiver = screen.getByLabelText(/휴대 전화번호/);
      fireEvent.focus(receiver);
      fireEvent.change(receiver, { target: { value: CLIENT.name } });
      fireEvent.click(await screen.findByText(CLIENT.name));
      expect(await screen.findByRole("button", { name: `${CLIENT.name} 수신자 제거` })).toBeInTheDocument();
      expect(bodyField()).toHaveValue("먼저 직접 쓴 문구");

      await act(async () => { list.resolve({ data: [NAME_ONLY] }); });
      await waitFor(() => expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("지점 안내 A"));
      expect(bodyField()).toHaveValue("먼저 직접 쓴 문구");
      expect(screen.getByRole("button", { name: `${CLIENT.name} 수신자 제거` })).toBeInTheDocument();

      fireEvent.click(sendButton());
      await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({ message: "먼저 직접 쓴 문구", clientId: 7, templateRef: { kind: "branch", id: "8" } }),
        expect.anything(),
      );
    });

    describe("the name follows the current recipient", () => {
      const OTHER = { id: 9, name: "김하늘", phone: "01099990000", address: "서울 강남구" };
      const pickSaved = async (client: { name: string }) => {
        const receiver = screen.getByLabelText(/휴대 전화번호/);
        fireEvent.focus(receiver);
        fireEvent.change(receiver, { target: { value: client.name } });
        // The receiver field's own dropdown: the name field can list the same client.
        const option = await waitFor(() => {
          const found = document.querySelector('[data-component*="recipient_row_autocomplete_option"][data-component$="-label"]');
          if (!found || found.textContent !== client.name) throw new Error("no option yet");
          return found;
        });
        fireEvent.click(option);
        await screen.findByRole("button", { name: `${client.name} 수신자 제거` });
      };
      // The typed number joins after a short delay, so wait for the chip count to change.
      const addSecondNumber = async () => {
        const chips = () => screen.queryAllByRole("button", { name: /수신자 제거/ }).length;
        const before = chips();
        const receiverInput = screen.getByLabelText(/휴대 전화번호/);
        fireEvent.focus(receiverInput);
        fireEvent.change(receiverInput, { target: { value: "010-1234-5678" } });
        fireEvent.keyDown(receiverInput, { key: "Enter" });
        await waitFor(() => expect(chips()).toBe(before + 1));
      };
      const removeRecipient = async (client: { name: string }) => {
        fireEvent.click(screen.getByRole("button", { name: `${client.name} 수신자 제거` }));
        await waitFor(() => expect(screen.queryByRole("button", { name: `${client.name} 수신자 제거` })).not.toBeInTheDocument());
      };
      const resolved = async () => waitFor(
        () => expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("지점 안내 A"),
      );
      const typeName = (value: string) => fireEvent.change(document.getElementById("recipient-name")!, { target: { value } });
      const expectNameBlocked = (name: string) => {
        expect(bodyField().value).not.toContain(name);
        fireEvent.click(sendButton());
        expectNothingSent();
      };

      it("does not send a removed saved recipient's name after the template list failed and was retried", async () => {
        const first = deferred<unknown>();
        const second = deferred<unknown>();
        mockApiGet.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        mockClients = [CLIENT];
        mockSearchParams = new URLSearchParams({ template: "8" });
        renderPage();

        await pickSaved(CLIENT);
        await act(async () => { first.reject(new Error("boom")); });
        expect(await screen.findByText("지점 템플릿을 새로 불러오지 못했어요")).toBeInTheDocument();
        await removeRecipient(CLIENT);
        await addManualRecipient();

        fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
        await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(2));
        await act(async () => { second.resolve({ data: [NAME_ONLY] }); });
        await resolved();
        await waitFor(() => expect(document.getElementById("recipient-name")).toBeInTheDocument());
        expect(document.getElementById("recipient-name")).toHaveValue("");
        expectNameBlocked(CLIENT.name);
      });

      it("does not send a removed saved recipient's name after the template loaded normally", async () => {
        mockApiGet.mockResolvedValue({ data: [NAME_ONLY] });
        mockClients = [CLIENT];
        mockSearchParams = new URLSearchParams({ template: "8" });
        renderPage();
        await resolved();

        await pickSaved(CLIENT);
        await waitFor(() => expect(bodyField()).toHaveValue(`${CLIENT.name} 산모님 안내`));
        await removeRecipient(CLIENT);
        await addManualRecipient();
        expectNameBlocked(CLIENT.name);
      });

      it("does not put a saved recipient's name in the shared body once another number is added", async () => {
        mockApiGet.mockResolvedValue({ data: [NAME_ONLY] });
        mockClients = [CLIENT];
        mockSearchParams = new URLSearchParams({ template: "8" });
        renderPage();
        await resolved();

        await pickSaved(CLIENT);
        await waitFor(() => expect(bodyField()).toHaveValue(`${CLIENT.name} 산모님 안내`));
        await addSecondNumber();
        expectNameBlocked(CLIENT.name);
      });

      it("sends only the newly picked saved recipient's number and name after the first was removed", async () => {
        mockApiGet.mockResolvedValue({ data: [NAME_ONLY] });
        mockClients = [CLIENT, OTHER];
        mockSearchParams = new URLSearchParams({ template: "8" });
        renderPage();
        await resolved();

        await pickSaved(CLIENT);
        await removeRecipient(CLIENT);
        await pickSaved(OTHER);
        await waitFor(() => expect(bodyField()).toHaveValue(`${OTHER.name} 산모님 안내`));
        fireEvent.click(sendButton());
        await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
        const [, payload] = mockApiPost.mock.calls[0] as [string, { message: string; receiver: string; clientId: number }];
        expect(payload.message).toBe(`${OTHER.name} 산모님 안내`);
        expect(payload.clientId).toBe(9);
        expect(payload.receiver).toBe("010-9999-0000");
        expect(JSON.stringify(payload)).not.toContain(CLIENT.name);
        expect(JSON.stringify(payload)).not.toContain("7777");
      });

      it("keeps a typed name when the recipient changes and the list refreshes, and keeps a cleared name cleared", async () => {
        const refresh = deferred<unknown>();
        const refreshAgain = deferred<unknown>();
        mockApiGet
          .mockResolvedValueOnce({ data: [NAME_ONLY] })
          .mockReturnValueOnce(refresh.promise)
          .mockReturnValueOnce(refreshAgain.promise);
        mockClients = [CLIENT];
        mockSearchParams = new URLSearchParams({ template: "8" });
        const { queryClient } = renderPage();
        await resolved();
        await waitFor(() => expect(document.getElementById("recipient-name")).toBeInTheDocument());

        typeName("직접 쓴 이름");
        await addSecondNumber();
        let refreshing!: Promise<unknown>;
        act(() => { refreshing = queryClient.refetchQueries({ queryKey: ["message-templates", "list"] }); });
        await act(async () => { refresh.resolve({ data: [NAME_ONLY] }); await refreshing; });
        await waitFor(() => expect(bodyField()).toHaveValue("직접 쓴 이름 산모님 안내"));
        fireEvent.click(sendButton());
        await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
        expect(mockApiPost).toHaveBeenCalledWith(
          "/message-deliveries/sms",
          expect.objectContaining({ message: "직접 쓴 이름 산모님 안내" }),
          expect.anything(),
        );
        mockApiPost.mockClear();
        mockDuplicateCheck.mockClear();

        // A name the person erased is not filled in again by a saved recipient already there.
        await pickSaved(CLIENT);
        typeName("임시");
        typeName("");
        act(() => { refreshing = queryClient.refetchQueries({ queryKey: ["message-templates", "list"] }); });
        await act(async () => { refreshAgain.resolve({ data: [NAME_ONLY] }); await refreshing; });
        await waitFor(() => expect(queryClient.getQueryState(["message-templates", "list"])?.fetchStatus).toBe("idle"));
        expect(document.getElementById("recipient-name")).toHaveValue("");
        expectNameBlocked(CLIENT.name);
      });

      const addNumber = async (value: string) => {
        const receiverInput = screen.getByLabelText(/휴대 전화번호/);
        fireEvent.focus(receiverInput);
        fireEvent.change(receiverInput, { target: { value } });
        fireEvent.keyDown(receiverInput, { key: "Enter" });
        await waitFor(() => expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument());
      };

      it("clears the typed name with the recipient after a successful send, so a second send to another number cannot reuse it", async () => {
        mockApiGet.mockResolvedValue({ data: [NAME_ONLY] });
        mockSearchParams = new URLSearchParams({ template: "8" });
        renderPage();
        await resolved();
        await waitFor(() => expect(document.getElementById("recipient-name")).toBeInTheDocument());

        typeName("첫번째 산모");
        await addNumber("010-1234-5678");
        await waitFor(() => expect(bodyField()).toHaveValue("첫번째 산모 산모님 안내"));
        fireEvent.click(sendButton());
        await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
        expect(mockApiPost).toHaveBeenCalledWith(
          "/message-deliveries/sms",
          expect.objectContaining({ message: "첫번째 산모 산모님 안내", receiver: "010-1234-5678" }),
          expect.anything(),
        );
        await waitFor(() => expect(screen.queryByRole("button", { name: /수신자 제거/ })).not.toBeInTheDocument());
        expect(document.getElementById("recipient-name")).toHaveValue("");

        mockApiPost.mockClear();
        mockDuplicateCheck.mockClear();
        await addNumber("010-2222-3333");
        expect(document.getElementById("recipient-name")).toHaveValue("");
        expect(bodyField().value).not.toContain("첫번째 산모");
        fireEvent.click(sendButton());
        expectNothingSent();

        // A name typed for the second recipient is the only one that goes out.
        typeName("두번째 산모");
        await waitFor(() => expect(bodyField()).toHaveValue("두번째 산모 산모님 안내"));
        fireEvent.click(sendButton());
        await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
        const [, payload] = mockApiPost.mock.calls[0] as [string, { message: string; receiver: string }];
        expect(payload.receiver).toBe("010-2222-3333");
        expect(payload.message).toBe("두번째 산모 산모님 안내");
        expect(JSON.stringify(payload)).not.toContain("첫번째 산모");
      });

      it("keeps the typed name and recipient after a failed send and sends the same draft on retry", async () => {
        mockApiGet.mockResolvedValue({ data: [NAME_ONLY] });
        mockSearchParams = new URLSearchParams({ template: "8" });
        const problem = createProblemDetails({ code: "MESSAGE_SEND_NOT_STARTED", requestId: "sms-request-123", outcome: "NOT_APPLIED" });
        mockApiPost.mockRejectedValueOnce({ response: { status: problem.status, data: problem } });
        renderPage();
        await resolved();
        await waitFor(() => expect(document.getElementById("recipient-name")).toBeInTheDocument());

        typeName("재시도 산모");
        await addNumber("010-1234-5678");
        fireEvent.click(sendButton());
        await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(sendButton()).not.toBeDisabled());

        expect(document.getElementById("recipient-name")).toHaveValue("재시도 산모");
        expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
        expect(bodyField()).toHaveValue("재시도 산모 산모님 안내");

        fireEvent.click(sendButton());
        await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(2));
        expect(mockApiPost).toHaveBeenLastCalledWith(
          "/message-deliveries/sms",
          expect.objectContaining({ message: "재시도 산모 산모님 안내", receiver: "010-1234-5678" }),
          expect.anything(),
        );
      });

      it("sends the saved recipient's name when it is the only recipient and the list loads", async () => {
        mockApiGet.mockResolvedValue({ data: [NAME_ONLY] });
        mockClients = [CLIENT];
        mockSearchParams = new URLSearchParams({ template: "8" });
        renderPage();
        await pickSaved(CLIENT);
        await waitFor(() => expect(bodyField()).toHaveValue(`${CLIENT.name} 산모님 안내`));
        fireEvent.click(sendButton());
        await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
        expect(mockApiPost).toHaveBeenCalledWith(
          "/message-deliveries/sms",
          expect.objectContaining({ message: `${CLIENT.name} 산모님 안내`, clientId: 7 }),
          expect.anything(),
        );
      });
    });

    describe("the recipient frame across a later refresh of the template list", () => {
      const NO_NAME = { ...WITH_NAME, content: "문구만 있어요" };
      const frameNodes = () => ({
        receiver: document.getElementById("receiver") as HTMLElement,
        slot: document.querySelector('[data-slot="template-name-slot"]') as HTMLElement | null,
        viewport: document.querySelector('[data-slot="template-fields-viewport"]') as HTMLElement,
        frame: document.querySelector('[data-slot="message-body-frame"]') as HTMLElement,
      });
      const select = () => screen.getByRole("combobox", { name: /템플릿 선택/ });

      it("keeps the receiver control mounted and focused, and the viewport and body frame in place, when a refresh started after mount adds the name row", async () => {
        const refresh = deferred<unknown>();
        mockApiGet.mockReturnValue(refresh.promise);
        mockSearchParams = new URLSearchParams({ template: "8" });
        const { queryClient } = renderPage({ freshTemplateList: [NO_NAME] });
        await waitFor(() => expect(bodyField()).toHaveValue("문구만 있어요"));
        expect(mockApiGet).not.toHaveBeenCalled();
        expect(queryClient.getQueryState(["message-templates", "list"])?.fetchStatus).toBe("idle");

        const before = frameNodes();
        expect(before.slot).toBeInTheDocument();
        expect(before.viewport).toBeInTheDocument();
        act(() => { before.receiver.focus(); });

        let refreshing!: Promise<unknown>;
        act(() => { refreshing = queryClient.refetchQueries({ queryKey: ["message-templates", "list"] }); });
        await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(1));
        const during = frameNodes();
        expect(during.receiver).toBe(before.receiver);
        expect(document.activeElement).toBe(before.receiver);
        expect(during.slot).toBe(before.slot);
        expect(during.viewport).toBe(before.viewport);
        expect(during.frame).toBe(before.frame);

        await act(async () => { refresh.resolve({ data: [WITH_NAME] }); await refreshing; });
        await waitFor(() => expect(document.getElementById("recipient-name")).toBeInTheDocument());
        const after = frameNodes();
        expect(after.receiver).toBe(before.receiver);
        expect(document.activeElement).toBe(before.receiver);
        expect(after.viewport).toBe(before.viewport);
        expect(after.viewport.querySelector('[data-template-variable-key="memo"]')).toBeInTheDocument();
        expect(after.frame).toBe(before.frame);
      });

      it("keeps the frame through a failed refresh, its retry, and the name row going away again", async () => {
        const refresh = deferred<unknown>();
        const retry = deferred<unknown>();
        mockApiGet
          .mockResolvedValueOnce({ data: [WITH_NAME] })
          .mockReturnValueOnce(refresh.promise)
          .mockReturnValueOnce(retry.promise);
        mockSearchParams = new URLSearchParams({ template: "8" });
        const { queryClient } = renderPage();
        await waitFor(() => expect(document.getElementById("recipient-name")).toBeInTheDocument());
        await waitFor(() => expect(queryClient.getQueryState(["message-templates", "list"])?.fetchStatus).toBe("idle"));

        const before = frameNodes();
        act(() => { before.receiver.focus(); });
        const stays = () => {
          const now = frameNodes();
          expect(now.receiver).toBe(before.receiver);
          expect(document.activeElement).toBe(before.receiver);
          expect(now.viewport).toBe(before.viewport);
          expect(now.frame).toBe(before.frame);
          expect(select()).toHaveTextContent("지점 안내 A");
        };

        let refreshing!: Promise<unknown>;
        act(() => { refreshing = queryClient.refetchQueries({ queryKey: ["message-templates", "list"] }); });
        await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(2));
        stays();
        await act(async () => { refresh.reject(new Error("boom")); await refreshing; });
        expect(await screen.findByText("지점 템플릿을 새로 불러오지 못했어요")).toBeInTheDocument();
        stays();

        fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
        await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(3));
        stays();
        await act(async () => { retry.resolve({ data: [NO_NAME] }); });
        await waitFor(() => expect(document.getElementById("recipient-name")).not.toBeInTheDocument());
        stays();
        expect(document.querySelector('[data-slot="template-name-slot"]')).toBeInTheDocument();
      });
    });
  });
});

describe("messages/new: 가격 안내 메시지의 서비스 기간과 지역", () => {
  const VOUCHER_TYPE = "A가1형";
  const VOUCHER_ROWS = [
    { id: 1, type: VOUCHER_TYPE, duration: "10", fullPrice: "2196000", grant: "1734000", actualPrice: "462000" },
    { id: 2, type: VOUCHER_TYPE, duration: "15", fullPrice: "2848000", grant: "2114000", actualPrice: "734000" },
  ];
  const BANK_ROWS = [
    { area: "Seogu", bankName: "농협은행", accNum: "351-1268-7728-43" },
    { area: "Namdonggu", bankName: "농협은행", accNum: "171777-52-129984" },
  ];

  it("keeps both items' names and trigger frames while their choices load, then lets valid choices be made", async () => {
    const bank = deferred<unknown>();
    const voucher = deferred<unknown>();
    mockBankPromise = bank.promise;
    mockVoucherPromise = voucher.promise;
    mockSearchParams = new URLSearchParams({ template: "PRICE_INFO" });
    renderPage();

    fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "김지니" } });
    await addManualRecipient();
    // The period list only starts loading once a voucher type is chosen.
    fireEvent.keyDown(screen.getByRole("combobox", { name: "바우처 유형 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "A가-1형" }));

    const duration = screen.getByRole("combobox", { name: "서비스 기간 *" });
    const region = screen.getByRole("combobox", { name: "지역 *" });
    const durationFrame = duration.className;
    const regionFrame = region.className;

    // Unchosen: each item keeps its own name; only the choices are shown as loading. Nothing blank.
    expect(duration).toHaveTextContent("서비스 기간");
    expect(region).toHaveTextContent("지역");
    expect(within(duration).getByRole("status", { name: "서비스 기간을 불러오는 중" })).toBeInTheDocument();
    expect(within(region).getByRole("status", { name: "지역을 불러오는 중" })).toBeInTheDocument();
    expect(duration).toBeDisabled();
    expect(region).toBeDisabled();
    fireEvent.keyDown(duration, { key: "ArrowDown" });
    fireEvent.keyDown(region, { key: "ArrowDown" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    // No false default is chosen for the user.
    expect(duration).not.toHaveTextContent("일");
    fireEvent.click(sendButton());
    expectNothingSent();

    await act(async () => {
      voucher.resolve(VOUCHER_ROWS);
      bank.resolve(BANK_ROWS);
    });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBeEnabled());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "지역 *" })).toBeEnabled());

    // Same controls, same frames, no loading indicators left.
    expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBe(duration);
    expect(screen.getByRole("combobox", { name: "지역 *" })).toBe(region);
    expect(duration.className).toBe(durationFrame);
    expect(region.className).toBe(regionFrame);
    expect(screen.queryByRole("status", { name: /불러오는 중/ })).not.toBeInTheDocument();
    // Still unchosen after loading: the name remains until the user picks.
    expect(duration).toHaveTextContent("서비스 기간");
    expect(region).toHaveTextContent("지역");

    fireEvent.keyDown(duration, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "10일" }));
    fireEvent.keyDown(region, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /서구/ }));

    expect(duration).toHaveTextContent("10일");
    expect(region).toHaveTextContent("서구");
    expect(bodyField().value).toContain("평일기준 10일");
    expect(bodyField().value).toContain("2,196,000원");
    expect(bodyField().value).toContain("농협은행 351-1268-7728-43");

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
    expect(mockApiPost).toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.objectContaining({ message: expect.stringContaining("농협은행 351-1268-7728-43") }),
      { params: { expectedBranchId: "branch-a" } },
    );
  });

  async function startPriceInfo() {
    mockSearchParams = new URLSearchParams({ template: "PRICE_INFO" });
    renderPage();
    fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "김지니" } });
    await addManualRecipient();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "바우처 유형 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "A가-1형" }));
  }
  const rejectedLookup = () => {
    const lookup = Promise.reject(new Error("boom"));
    lookup.catch(() => undefined);
    return lookup;
  };
  const slotOf = (id: string) => document.getElementById(`${id}-message`);

  it("ends in an empty or failed list without enabling a choice or sending, and says which", async () => {
    const bank = deferred<unknown>();
    const voucher = deferred<unknown>();
    mockBankPromise = bank.promise;
    mockVoucherPromise = voucher.promise;
    await startPriceInfo();
    const duration = screen.getByRole("combobox", { name: "서비스 기간 *" });
    const region = screen.getByRole("combobox", { name: "지역 *" });
    const frames = [duration.className, region.className];
    const durationRow = slotOf("price-info-duration")!.parentElement!;
    const regionRow = slotOf("price-info-bank-account")!.parentElement!;

    await act(async () => {
      voucher.resolve([]);
      bank.reject(new Error("boom"));
    });
    await waitFor(() => expect(screen.queryByRole("status", { name: /불러오는 중/ })).not.toBeInTheDocument());

    // The names stay; with nothing to choose the controls stay locked and nothing is sent.
    expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBe(duration);
    expect(screen.getByRole("combobox", { name: "지역 *" })).toBe(region);
    expect(duration).toHaveTextContent("서비스 기간");
    expect(region).toHaveTextContent("지역");
    expect(duration).toBeDisabled();
    expect(region).toBeDisabled();
    expect([duration.className, region.className]).toEqual(frames);
    // Empty and failed read differently, each in its own already-reserved slot; the rows keep their shape.
    expect(slotOf("price-info-duration")).toHaveTextContent("선택할 기간이 없어요");
    expect(slotOf("price-info-bank-account")).toHaveTextContent("불러오지 못했어요");
    expect(slotOf("price-info-duration")!.parentElement).toBe(durationRow);
    expect(slotOf("price-info-bank-account")!.parentElement).toBe(regionRow);
    // Only the failed lookup offers a retry.
    expect(screen.getByRole("button", { name: "지역 다시 불러오기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "서비스 기간 다시 불러오기" })).not.toBeInTheDocument();
    fireEvent.click(sendButton());
    expectNothingSent();
  });

  it("retries a failed list without showing stale rows, then recovers into valid choices", async () => {
    const failedBank = deferred<unknown>();
    const failedVoucher = deferred<unknown>();
    mockBankPromise = failedBank.promise;
    mockVoucherPromise = failedVoucher.promise;
    await startPriceInfo();
    const duration = screen.getByRole("combobox", { name: "서비스 기간 *" });
    await act(async () => {
      failedBank.reject(new Error("boom"));
      failedVoucher.reject(new Error("boom"));
    });
    const region = screen.getByRole("combobox", { name: "지역 *" });
    await screen.findByRole("button", { name: "지역 다시 불러오기" });
    await screen.findByRole("button", { name: "서비스 기간 다시 불러오기" });
    expect(slotOf("price-info-duration")).toHaveTextContent("불러오지 못했어요");
    expect(duration).toBeDisabled();
    expect(region).toBeDisabled();
    fireEvent.click(sendButton());
    expectNothingSent();

    // While the retry runs the message and button give way to the loading state, still no choices.
    const bank = deferred<unknown>();
    const voucher = deferred<unknown>();
    mockBankPromise = bank.promise;
    mockVoucherPromise = voucher.promise;
    fireEvent.click(screen.getByRole("button", { name: "지역 다시 불러오기" }));
    fireEvent.click(screen.getByRole("button", { name: "서비스 기간 다시 불러오기" }));
    expect(await screen.findByRole("status", { name: "지역을 불러오는 중" })).toBeInTheDocument();
    expect(await screen.findByRole("status", { name: "서비스 기간을 불러오는 중" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /다시 불러오기/ })).not.toBeInTheDocument();
    expect(slotOf("price-info-duration")).not.toHaveTextContent("불러오지 못했어요");
    expect(slotOf("price-info-bank-account")).not.toHaveTextContent("불러오지 못했어요");
    expect(duration).toBeDisabled();
    expect(region).toBeDisabled();

    await act(async () => {
      voucher.resolve(VOUCHER_ROWS);
      bank.resolve(BANK_ROWS);
    });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBeEnabled());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "지역 *" })).toBeEnabled());
    expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBe(duration);
    expect(slotOf("price-info-duration")).not.toHaveTextContent("불러오지 못했어요");
    expect(slotOf("price-info-bank-account")).not.toHaveTextContent("불러오지 못했어요");
    expect(screen.queryByRole("button", { name: /다시 불러오기/ })).not.toBeInTheDocument();
    expectNothingSent();

    fireEvent.keyDown(duration, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "10일" }));
    fireEvent.keyDown(region, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /서구/ }));
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
  });

  it("keeps the lookup notice through a blocked send instead of asking to fill the disabled picker", async () => {
    mockBankPromise = rejectedLookup();
    mockVoucherPromise = Promise.resolve([]);
    await startPriceInfo();
    await screen.findByRole("button", { name: "지역 다시 불러오기" });
    await waitFor(() => expect(slotOf("price-info-duration")).toHaveTextContent("선택할 기간이 없어요"));

    fireEvent.click(sendButton());
    expectNothingSent();
    expect(slotOf("price-info-duration")).toHaveTextContent("선택할 기간이 없어요");
    expect(slotOf("price-info-duration")).not.toHaveTextContent("입력해 주세요");
    expect(slotOf("price-info-bank-account")).toHaveTextContent("불러오지 못했어요");
    expect(slotOf("price-info-bank-account")).not.toHaveTextContent("입력해 주세요");
  });

  it("does not send a chosen region's old account after its refresh fails, then follows the recovered figures", async () => {
    mockBankPromise = Promise.resolve(BANK_ROWS);
    mockVoucherPromise = Promise.resolve(VOUCHER_ROWS);
    mockSearchParams = new URLSearchParams({ template: "PRICE_INFO" });
    const { queryClient } = renderPage();
    fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "김지니" } });
    await addManualRecipient();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "바우처 유형 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "A가-1형" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBeEnabled());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "지역 *" })).toBeEnabled());
    fireEvent.keyDown(screen.getByRole("combobox", { name: "서비스 기간 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "10일" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "지역 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /서구/ }));
    expect(bodyField().value).toContain("351-1268-7728-43");

    // The refresh fails: the choice stays visible, but the old account must not go out.
    mockBankPromise = rejectedLookup();
    await act(async () => { await queryClient.refetchQueries({ queryKey: ["bank-account-infos"] }).catch(() => undefined); });
    await screen.findByRole("button", { name: "지역 다시 불러오기" });
    expect(screen.getByRole("combobox", { name: "지역 *" })).toBeDisabled();
    fireEvent.click(sendButton());
    expectNothingSent();
    expect(slotOf("price-info-bank-account")).toHaveTextContent("불러오지 못했어요");

    // Recovery brings newer figures, and the body follows them before anything is sent.
    mockBankPromise = Promise.resolve([
      { area: "Seogu", bankName: "농협은행", accNum: "999-0000-1111-22" },
      BANK_ROWS[1],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "지역 다시 불러오기" }));
    await waitFor(() => expect(bodyField().value).toContain("999-0000-1111-22"));
    expect(bodyField().value).not.toContain("351-1268-7728-43");
    expectNothingSent();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost).toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.objectContaining({ message: expect.stringContaining("999-0000-1111-22") }),
      { params: { expectedBranchId: "branch-a" } },
    );
  });

  async function chooseRegionOnSettledLists() {
    mockBankPromise = Promise.resolve(BANK_ROWS);
    mockVoucherPromise = Promise.resolve(VOUCHER_ROWS);
    mockSearchParams = new URLSearchParams({ template: "PRICE_INFO" });
    const { queryClient } = renderPage();
    fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "김지니" } });
    await addManualRecipient();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "바우처 유형 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "A가-1형" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBeEnabled());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "지역 *" })).toBeEnabled());
    fireEvent.keyDown(screen.getByRole("combobox", { name: "서비스 기간 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "10일" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "지역 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /서구/ }));
    expect(bodyField().value).toContain("351-1268-7728-43");
    // Fails the region refresh in microtasks only: the cache is in `error` before React renders it.
    const failRegionRefreshBeforeRender = async () => {
      mockBankPromise = rejectedLookup();
      await queryClient.refetchQueries({ queryKey: ["bank-account-infos"] });
      expect(queryClient.getQueryState(["bank-account-infos"])?.status).toBe("error");
      expect(screen.queryByRole("button", { name: "지역 다시 불러오기" })).not.toBeInTheDocument();
    };
    const recoverRegions = async () => {
      mockBankPromise = Promise.resolve(BANK_ROWS);
      fireEvent.click(await screen.findByRole("button", { name: "지역 다시 불러오기" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "지역 다시 불러오기" })).not.toBeInTheDocument());
      expect(mockApiPost).not.toHaveBeenCalled();
    };
    return { queryClient, failRegionRefreshBeforeRender, recoverRegions };
  }

  it("does not send the old account when the region lookup fails before React renders it while the duplicate check completes", async () => {
    const check = deferred<unknown>();
    mockDuplicateCheck.mockReturnValueOnce(check.promise);
    const { failRegionRefreshBeforeRender, recoverRegions } = await chooseRegionOnSettledLists();

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    await failRegionRefreshBeforeRender();

    check.resolve({ data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current" } });
    await drainMicrotasks();
    expect(mockApiPost).not.toHaveBeenCalled();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(slotOf("price-info-bank-account")).toHaveTextContent("불러오지 못했어요"));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();

    await recoverRegions();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost).toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.objectContaining({ message: expect.stringContaining("351-1268-7728-43") }),
      expect.anything(),
    );
  });

  it("does not send the old account when the region lookup fails before React renders it while the duplicate confirmation is approved", async () => {
    mockDuplicateCheck.mockResolvedValue({ data: {
      checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current",
    } });
    const { failRegionRefreshBeforeRender, recoverRegions } = await chooseRegionOnSettledLists();

    fireEvent.click(sendButton());
    await screen.findByRole("dialog", { name: "중복 발송을 확인해 주세요" });
    await failRegionRefreshBeforeRender();

    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "확인 후 발송" }));
    await drainMicrotasks();
    expect(mockApiPost).not.toHaveBeenCalled();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(slotOf("price-info-bank-account")).toHaveTextContent("불러오지 못했어요"));
    expect(mockApiPost).not.toHaveBeenCalled();

    await recoverRegions();
    fireEvent.click(sendButton());
    fireEvent.click(within(await screen.findByRole("dialog", { name: "중복 발송을 확인해 주세요" })).getByRole("button", { name: "확인 후 발송" }));
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
  });

  it("does not post when the region lookup fails after the send is accepted but before the mutation runs", async () => {
    const { failRegionRefreshBeforeRender, recoverRegions, queryClient } = await chooseRegionOnSettledLists();
    // Starts the failing refresh the moment the duplicate check resolves, so it lands between the
    // check's decision and the POST.
    mockDuplicateCheck.mockImplementationOnce(async () => {
      await failRegionRefreshBeforeRender().catch(() => undefined);
      return { data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current" } };
    });
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(queryClient.getQueryState(["bank-account-infos"])?.status).toBe("error");
    expect(mockApiPost).not.toHaveBeenCalled();
    await recoverRegions();
  });

  it("keeps text written into the body when a refreshed account arrives, and holds the send until the old account is gone", async () => {
    const { queryClient } = await chooseRegionOnSettledLists();
    const written = `${bodyField().value}\n입금 확인 후 연락드립니다.`;
    fireEvent.change(bodyField(), { target: { value: written } });

    mockBankPromise = Promise.resolve([{ ...BANK_ROWS[0], accNum: "999-0000-1111-22" }, BANK_ROWS[1]]);
    await act(async () => { await queryClient.refetchQueries({ queryKey: ["bank-account-infos"] }); });

    // The written text survives; the old account in it is not silently sent.
    await waitFor(() => expect(bodyField().value).toBe(written));
    fireEvent.click(sendButton());
    expectNothingSent();
    expect(await screen.findByText("본문을 확인해 주세요")).toBeInTheDocument();
    expect(bodyField().value).toBe(written);

    // Reviewing the body (replacing the old account) releases the send, with the written text intact.
    fireEvent.change(bodyField(), { target: { value: written.replace("351-1268-7728-43", "999-0000-1111-22") } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost).toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.objectContaining({ message: expect.stringContaining("입금 확인 후 연락드립니다.") }),
      expect.anything(),
    );
    expect(mockApiPost.mock.calls[0][1].message).not.toContain("351-1268-7728-43");
  });

  it("holds the send when the account and the period list refresh in the same act, even if only the account is left stale in the body", async () => {
    const { queryClient } = await chooseRegionOnSettledLists();
    const written = `${bodyField().value}\n입금 확인 후 연락드립니다.`;
    fireEvent.change(bodyField(), { target: { value: written } });
    const voucherKey = queryClient.getQueryCache().getAll().find((query) => query.queryKey[0] === "voucher-price-infos" && Boolean(query.queryKey[1]))!.queryKey;

    act(() => {
      queryClient.setQueryData(["bank-account-infos"], [{ ...BANK_ROWS[0], accNum: "999-0000-1111-22" }, BANK_ROWS[1]]);
      queryClient.setQueryData(voucherKey, VOUCHER_ROWS.map((row) => (row.duration === "10" ? { ...row, fullPrice: "2300000" } : row)));
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // The user fixes the amount but leaves the old account in the written text.
    fireEvent.change(bodyField(), { target: { value: written.replace("2,196,000원", "2,300,000원") } });
    expect(bodyField().value).toContain("351-1268-7728-43");
    fireEvent.click(sendButton());
    expectNothingSent();
    expect(await screen.findByText("본문을 확인해 주세요")).toBeInTheDocument();

    // Replacing the old account as well releases the send.
    fireEvent.change(bodyField(), { target: { value: bodyField().value.replace("351-1268-7728-43", "999-0000-1111-22") } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost.mock.calls[0][1].message).toContain("999-0000-1111-22");
    expect(mockApiPost.mock.calls[0][1].message).not.toContain("351-1268-7728-43");
  });

  const PAUSED_ACCOUNT = "999-0000-1111-22";
  const refreshedBank = (accNum = PAUSED_ACCOUNT) => [{ ...BANK_ROWS[0], accNum }, BANK_ROWS[1]];
  const pausedMutation = (queryClient: { getMutationCache: () => { getAll: () => Array<{ state: { isPaused: boolean } }> } }) =>
    queryClient.getMutationCache().getAll().some((mutation) => mutation.state.isPaused);
  async function pauseSendOffline(queryClient: Parameters<typeof pausedMutation>[0]) {
    act(() => { onlineManager.setOnline(false); });
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(pausedMutation(queryClient)).toBe(true));
    expect(mockApiPost).not.toHaveBeenCalled();
  }
  const goOnline = async () => {
    await act(async () => { onlineManager.setOnline(true); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };

  const expectResumedSendRefused = async (queryClient: { getMutationCache: () => { getAll: () => Array<{ state: { status: string; error: unknown } }> } }) => {
    await waitFor(() => expect(queryClient.getMutationCache().getAll().some((mutation) => mutation.state.status === "error")).toBe(true));
    const failed = queryClient.getMutationCache().getAll().find((mutation) => mutation.state.status === "error")!;
    expect((failed.state.error as Error).name).toBe("PriceInputsNotCurrentError");
    expect(mockApiPost).not.toHaveBeenCalled();
  };

  it("does not post a paused request's old account when the region lookup changes before it resumes, and sends the new one on resubmit", async () => {
    const { queryClient } = await chooseRegionOnSettledLists();
    await pauseSendOffline(queryClient);

    act(() => { queryClient.setQueryData(["bank-account-infos"], refreshedBank()); });
    await waitFor(() => expect(bodyField().value).toContain(PAUSED_ACCOUNT));
    await goOnline();

    // The form already shows the new account, but the request that resumed still carries the old one.
    expect(mockApiPost).not.toHaveBeenCalled();
    await expectResumedSendRefused(queryClient);
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost.mock.calls[0][1].message).toContain(PAUSED_ACCOUNT);
    expect(mockApiPost.mock.calls[0][1].message).not.toContain("351-1268-7728-43");
  });

  it("does not post a paused request when the lookup is refetched with the same data, and the same draft resubmits with its own key", async () => {
    const { queryClient } = await chooseRegionOnSettledLists();
    await pauseSendOffline(queryClient);
    const firstKey = mockDuplicateCheck.mock.calls[0][1].idempotencyKey;

    act(() => { queryClient.setQueryData(["bank-account-infos"], BANK_ROWS.map((row) => ({ ...row }))); });
    await goOnline();
    expect(mockApiPost).not.toHaveBeenCalled();
    await expectResumedSendRefused(queryClient);

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost.mock.calls[0][1].idempotencyKey).toBe(firstKey);
    expect(mockApiPost.mock.calls[0][1]).not.toHaveProperty("duplicateDecision");
    expect(mockApiPost.mock.calls[0][1].message).toContain("351-1268-7728-43");
  });

  it("does not post a paused request when the period list changes before it resumes", async () => {
    const { queryClient } = await chooseRegionOnSettledLists();
    await pauseSendOffline(queryClient);

    const voucherKey = queryClient.getQueryCache().getAll().find((query) => query.queryKey[0] === "voucher-price-infos" && Boolean(query.queryKey[1]))!.queryKey;
    act(() => {
      queryClient.setQueryData(voucherKey, VOUCHER_ROWS.map((row) => (row.duration === "10" ? { ...row, fullPrice: "2300000" } : row)));
    });
    await waitFor(() => expect(bodyField().value).toContain("2,300,000원"));
    await goOnline();
    await expectResumedSendRefused(queryClient);

    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost.mock.calls[0][1].message).toContain("2,300,000원");
  });

  it("sends a paused request that resumes with nothing changed", async () => {
    const { queryClient } = await chooseRegionOnSettledLists();
    await pauseSendOffline(queryClient);
    await goOnline();
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost.mock.calls[0][1].message).toContain("351-1268-7728-43");
  });

  describe("amounts keep their own source after a client is chosen", () => {
    const AMOUNTS_TEMPLATE = "{{name}} 산모님\n총 {{fullPrice}}원 / 지원 {{grant}}원 / 본인 {{actualPrice}}원";
    const REFRESHED_ROWS = [
      { id: 1, type: VOUCHER_TYPE, duration: "10", fullPrice: "2300000", grant: "1800000", actualPrice: "500000" },
      VOUCHER_ROWS[1],
    ];
    const clientWith = (amounts: Record<string, string | null>) => ({
      id: 7, name: "박서연", phone: "01077778888", createdAt: null, updatedAt: null, birthday: null, dueDate: null,
      birthDate: null, address: null, primaryEmployee: null, secondaryEmployee: null, type: "", duration: null,
      fullPrice: null, grant: null, actualPrice: null, startDate: null, endDate: null, areaId: null, ...amounts,
    });

    it.each([
      ["no saved amounts", {}, "2,300,000원 / 지원 1,800,000원 / 본인 500,000원"],
      ["only the total saved", { fullPrice: "2250000" }, "2,250,000원 / 지원 1,800,000원 / 본인 500,000원"],
      ["all saved, same as the list today", { fullPrice: "2196000", grant: "1734000", actualPrice: "462000" }, "2,196,000원 / 지원 1,734,000원 / 본인 462,000원"],
    ])("follows a refreshed list only for amounts the client did not save: %s", async (_name, amounts, expected) => {
      mockUseSystemTemplate.mockImplementation((key: string) => readyTemplate(key, key === "PRICE_INFO" ? AMOUNTS_TEMPLATE : `${key} 기본 문구`));
      mockClients = [clientWith(amounts)];
      mockBankPromise = Promise.resolve(BANK_ROWS);
      mockVoucherPromise = Promise.resolve(VOUCHER_ROWS);
      mockSearchParams = new URLSearchParams({ template: "PRICE_INFO" });
      const { queryClient } = renderPage();
      fireEvent.keyDown(screen.getByRole("combobox", { name: "바우처 유형 *" }), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: "A가-1형" }));
      await waitFor(() => expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBeEnabled());
      fireEvent.keyDown(screen.getByRole("combobox", { name: "서비스 기간 *" }), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: "10일" }));
      expect(bodyField().value).toContain("2,196,000원 / 지원 1,734,000원 / 본인 462,000원");

      const nameInput = screen.getByLabelText(/산모님 성함/);
      fireEvent.focus(nameInput);
      fireEvent.change(nameInput, { target: { value: "박서연" } });
      fireEvent.click(await screen.findByText("박서연"));
      await screen.findByRole("button", { name: "박서연 수신자 제거" });

      mockVoucherPromise = Promise.resolve(REFRESHED_ROWS);
      await act(async () => { await queryClient.refetchQueries({ queryKey: ["voucher-price-infos"] }); });
      await waitFor(() => expect(bodyField().value).toContain(expected));

      fireEvent.click(sendButton());
      await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
      expect(mockApiPost.mock.calls[0][1].message).toContain(expected);
    });
  });

  it("blocks an old account whose separators were removed from a hand-edited body, and releases it once the body is corrected", async () => {
    const { queryClient } = await chooseRegionOnSettledLists();
    const written = `${bodyField().value}\n입금 확인 후 연락드립니다.`;
    fireEvent.change(bodyField(), { target: { value: written } });
    mockBankPromise = Promise.resolve(refreshedBank());
    await act(async () => { await queryClient.refetchQueries({ queryKey: ["bank-account-infos"] }); });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "지역 *" })).toBeEnabled());

    const reformatted = written.replace("351-1268-7728-43", "3511268772843");
    fireEvent.change(bodyField(), { target: { value: reformatted } });
    fireEvent.click(sendButton());
    expectNothingSent();
    expect(await screen.findByText("본문을 확인해 주세요")).toBeInTheDocument();
    expect(bodyField().value).toBe(reformatted);

    // Digits elsewhere in the text are not joined into an account.
    const corrected = written.replace("351-1268-7728-43", PAUSED_ACCOUNT).replace("입금 확인", "입금 확인 3511 번호 확인");
    fireEvent.change(bodyField(), { target: { value: corrected } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost.mock.calls[0][1].message).toBe(corrected);
  });

  it("releases a hand-edited body once the refreshed account returns to the value it holds", async () => {
    const { queryClient } = await chooseRegionOnSettledLists();
    const written = `${bodyField().value}\n입금 확인 후 연락드립니다.`;
    fireEvent.change(bodyField(), { target: { value: written } });

    mockBankPromise = Promise.resolve(refreshedBank());
    await act(async () => { await queryClient.refetchQueries({ queryKey: ["bank-account-infos"] }); });
    fireEvent.click(sendButton());
    expectNothingSent();
    expect(await screen.findByText("본문을 확인해 주세요")).toBeInTheDocument();

    mockBankPromise = Promise.resolve(BANK_ROWS);
    await act(async () => { await queryClient.refetchQueries({ queryKey: ["bank-account-infos"] }); });
    await waitFor(() => expect(screen.queryByText("본문을 확인해 주세요")).not.toBeInTheDocument());
    expect(bodyField().value).toBe(written);
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost.mock.calls[0][1].message).toBe(written);
  });

  it("gives the picker frames and retry buttons their own slots and owner paths", async () => {
    mockBankPromise = rejectedLookup();
    mockVoucherPromise = rejectedLookup();
    await startPriceInfo();
    const retry = await screen.findByRole("button", { name: "지역 다시 불러오기" });
    await screen.findByRole("button", { name: "서비스 기간 다시 불러오기" });
    // A blocked send keeps each lookup's own notice instead of asking to fill the locked picker.
    fireEvent.click(sendButton());
    expectNothingSent();
    expect(slotOf("price-info-duration")).toHaveTextContent("불러오지 못했어요");
    expect(slotOf("price-info-duration")).not.toHaveTextContent("입력해 주세요");
    expect(slotOf("price-info-bank-account")).toHaveTextContent("불러오지 못했어요");
    const frames = document.querySelectorAll('[data-slot="price-info-select-frame"]');
    expect(frames).toHaveLength(2);
    const frame = retry.parentElement!;
    expect(frame).toHaveAttribute("data-slot", "price-info-select-frame");
    expect(retry).toHaveAttribute("data-slot", "price-info-select-retry");
    const frameName = frame.getAttribute("data-component")!;
    expect(retry.getAttribute("data-component")).toBe(`${frameName}_retry`);
    expect(screen.getByRole("combobox", { name: "지역 *" }).getAttribute("data-component")).toBe(`${frameName}_select`);
    expect(frameName.startsWith(frame.parentElement!.getAttribute("data-component")!)).toBe(true);
  });

  it("says plainly when no regions are registered", async () => {
    mockBankPromise = Promise.resolve([]);
    mockVoucherPromise = Promise.resolve(VOUCHER_ROWS);
    await startPriceInfo();
    await waitFor(() => expect(slotOf("price-info-bank-account")).toHaveTextContent("등록된 지역이 없어요"));
    expect(screen.getByRole("combobox", { name: "지역 *" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "지역 다시 불러오기" })).not.toBeInTheDocument();
    expect(slotOf("price-info-duration")).not.toHaveTextContent("불러오지 못했어요");
    fireEvent.click(sendButton());
    expectNothingSent();
  });
});
