import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { createProblemDetails } from "@babyjamjam/shared";

import NewMessagePage from "../page";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";

const FORM_CARD_CONTENT =
  "mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content";

const mockApiPost = jest.fn();
const mockDuplicateCheck = jest.fn();
let mockBranchId = "branch-a";
const mockPush = jest.fn();
const mockUseAllClients = jest.fn();
const mockUseSystemTemplate = jest.fn();
const mockUseSystemTemplates = jest.fn();
const mockUseBranchTemplates = jest.fn();
const mockGetMessageSenderApproval = jest.fn();
const mockUseBankAccountInfos = jest.fn();
const mockUseVoucherPriceInfos = jest.fn();
const mockUseVoucherYears = jest.fn();
const mockUseMessagesPermissionGuard = jest.fn();
const mockClipboardWriteText = jest.fn();
let mockSearchParams = new URLSearchParams();

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: mockClipboardWriteText },
  });
});

const mockClients: Client[] = [
  {
    id: 7,
    name: "박서연",
    createdAt: null,
    updatedAt: null,
    birthday: null,
    dueDate: null,
    birthDate: null,
    address: "인천 연수구",
    phone: "01077778888",
    primaryEmployee: null,
    secondaryEmployee: null,
    type: "A통합-2형",
    duration: 10,
    fullPrice: "2196000",
    grant: "1734000",
    actualPrice: "462000",
    startDate: "2026-06-10T00:00:00.000Z",
    endDate: null,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: null,
    bookingConfirmedAt: null,
    eDocId: null,
    areaId: "Seogu",
    hasSigned: false,
    documentStatus: null,
  },
];

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
  usePathname: () => "/messages/new",
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "user-1", role: "user", branchRole: "manager", branchId: mockBranchId },
    isPending: false,
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

jest.mock("@/hooks/use-message-templates", () => ({
  useMessageTemplates: () => ({ data: mockUseBranchTemplates() }),
}));

jest.mock("@/features/system-templates/hooks", () => ({
  useSystemTemplate: (key: string) => mockUseSystemTemplate(key),
  useSystemTemplates: () => mockUseSystemTemplates(),
}));

jest.mock("@/hooks/useClients", () => ({
  useAllClients: () => mockUseAllClients(),
}));

jest.mock("@/hooks", () => ({
  useBankAccountInfos: () => mockUseBankAccountInfos(),
  useVoucherPriceTables: (tables: { type: string; year: number }[]) =>
    tables.map(({ type, year }) => mockUseVoucherPriceInfos(type, year)),
  useVoucherPriceInfos: (type: string, year?: number) => mockUseVoucherPriceInfos(type, year),
  useVoucherYears: () => mockUseVoucherYears(),
}));

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
    post: jest.fn((url: string, payload: unknown, config: unknown) => url === "/message-deliveries/sms/duplicate-check"
      ? mockDuplicateCheck(url, payload, config)
      : mockApiPost(url, payload)),
  },
}));

jest.mock("@/services/api", () => ({
  settingsApi: {
    getMessageSenderApproval: () => mockGetMessageSenderApproval(),
  },
}));

jest.mock("@/app/(shell)/messages/MessagesPermissionGuard", () => ({
  useMessagesPermissionGuard: () => mockUseMessagesPermissionGuard(),
}));

// A typist presses real keys. Setting one up also swaps in its own clipboard, which the copy
// tests do not expect, so the one of this suite is put back.
function typist() {
  const clipboard = navigator.clipboard;
  const user = userEvent.setup();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
  return user;
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <NewMessagePage />
    </QueryClientProvider>,
  );
}

/** The receiver field's single message slot, in its label row. */
function receiverSlot(): HTMLElement {
  return document.getElementById("receiver-message") as HTMLElement;
}

async function addManualRecipient(value: string) {
  const receiverInput = screen.getByLabelText(/휴대 전화번호/);

  fireEvent.focus(receiverInput);
  fireEvent.change(receiverInput, { target: { value } });
  fireEvent.keyDown(receiverInput, { key: "Enter" });

  await waitFor(() => {
    expect(screen.getAllByRole("button", { name: /수신자 제거/ }).length).toBeGreaterThan(0);
  });
}

async function openTemplateSelect() {
  const trigger = screen.getByRole("combobox", { name: /템플릿 선택/ });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  await screen.findByRole("option", { name: "인사 메시지" });
}

const receiptLinkPreparation = {
  clientId: 7,
  clientName: "박서연",
  recipientPhone: "01077778888",
  documentId: "doc-7",
  receiptUrl: "https://m.admin.babyjamjam.com/receipt/receipt-7",
  expiresAt: "2026-09-24T00:00:00.000Z",
};

async function renderPreparedServiceEndNotice() {
  renderPage();
  await openTemplateSelect();
  fireEvent.click(screen.getByRole("option", { name: "서비스 종료 안내" }));

  const recipientNameInput = screen.getByLabelText(/산모님 성함/);
  fireEvent.focus(recipientNameInput);
  fireEvent.change(recipientNameInput, { target: { value: "박서연" } });
  fireEvent.click(await screen.findByText("박서연"));

  const sendButton = screen.getByRole("button", { name: "즉시 발송" });
  // The button is always pressable; the receiver slot clears once the receipt link is prepared.
  await waitFor(() => expect(receiverSlot()).toBeEmptyDOMElement());
  return sendButton;
}

function mockReceiptLinkSendFailure(error: unknown) {
  mockApiPost.mockImplementation((url: string) => {
    if (url === "/receipt-links/prepare") {
      return Promise.resolve({ data: receiptLinkPreparation });
    }
    if (url === "/receipt-links/send") {
      return Promise.reject(error);
    }
    return Promise.resolve({ data: {} });
  });
}

function validSmsResponse(receiver = "010-1234-5678", resultOverrides: Record<string, unknown> = {}) {
  return {
    data: {
      provider: "aligo_sms",
      triggerType: "immediate",
      request: {
        receiver,
        msgType: "SMS",
        testMode: false,
      },
      result: {
        resultCode: 1,
        message: "accepted",
        successCount: 1,
        errorCount: 0,
        msgType: "SMS",
        ...resultOverrides,
      },
    },
  };
}

type SmsProblemCode =
  | "MESSAGE_SEND_NOT_STARTED"
  | "MESSAGE_SEND_UNCONFIRMED"
  | "MESSAGE_SEND_REJECTED"
  | "MESSAGE_SEND_PARTIAL";

function smsProblem(code: SmsProblemCode, outcome: "NOT_APPLIED" | "FAILED" | "PARTIALLY_APPLIED" | "UNKNOWN") {
  const problem = createProblemDetails({
    code,
    requestId: "sms-request-123",
    outcome,
  });
  return { response: { status: problem.status, data: problem } };
}

describe("NewMessagePage", () => {
  beforeEach(() => {
    mockBranchId = "branch-a";
    mockUseBranchTemplates.mockReturnValue([]);
    mockDuplicateCheck.mockReset();
    mockDuplicateCheck.mockResolvedValue({ data: {
      checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current",
    } });
    (api.post as jest.Mock).mockClear();
    mockPush.mockClear();
    mockGetMessageSenderApproval.mockReset();
    mockUseMessagesPermissionGuard.mockReset();
    mockUseMessagesPermissionGuard.mockReturnValue({
      isLoading: false,
      needsSenderApproval: false,
    });
    mockGetMessageSenderApproval.mockResolvedValue({
      approvalStatus: "approved",
      isApproved: true,
      canRequest: true,
      requestedAt: "2026-06-04T00:00:00.000Z",
      approvedAt: "2026-06-04T00:00:00.000Z",
    });
    mockUseAllClients.mockReset();
    mockUseAllClients.mockReturnValue({ data: mockClients, isLoading: false });
    mockUseBankAccountInfos.mockReset();
    mockUseBankAccountInfos.mockReturnValue({
      data: [
        { area: "Seogu", bankName: "농협은행", accNum: "351-1268-7728-43" },
        { area: "Namdonggu", bankName: "농협은행", accNum: "171777-52-129984" },
      ],
      isLoading: false,
    });
    mockUseVoucherYears.mockReset();
    mockUseVoucherYears.mockReturnValue({ data: undefined });
    mockUseVoucherPriceInfos.mockReset();
    mockUseVoucherPriceInfos.mockImplementation((type: string) => ({
      data: type
        ? [
          {
            id: 13,
            type,
            duration: "10",
            fullPrice: "2196000",
            grant: "1734000",
            actualPrice: "462000",
          },
          {
            id: 14,
            type,
            duration: "15",
            fullPrice: "2848000",
            grant: "2114000",
            actualPrice: "734000",
          },
        ]
        : [],
      isLoading: false,
    }));
    mockUseSystemTemplate.mockReset();
    mockUseSystemTemplate.mockImplementation((key: string) => {
      if (key === "GREETING" || key === "greeting") {
        return {
          data: {
            id: "system-greeting",
            templateKey: "GREETING",
            name: "인사 메시지",
            description: "고객 인사 메시지",
            content: "안녕하세요, 인천 아이미래로 입니다 :)",
            requiredVariables: [],
            customVariables: [],
            updatedAt: "2026-06-04T00:00:00.000Z",
          },
        };
      }

      if (key === "SERVICE_INFO" || key === "service-info") {
        return {
          data: {
            id: "system-service-info",
            templateKey: "SERVICE_INFO",
            name: "서비스 안내",
            description: "서비스 안내 메시지",
            content: "{{name}} 산모님~♡\n서비스 시작일: {{serviceDate}}\n산후관리서비스 관련 안내사항을 보내드립니다 :)",
            requiredVariables: [
              {
                key: "name",
                label: "산모명",
                type: "string",
                required: true,
              },
              {
                key: "serviceDate",
                label: "서비스 시작일",
                type: "string",
                required: true,
              },
            ],
            customVariables: [],
            updatedAt: "2026-06-04T00:00:00.000Z",
          },
        };
      }

      return { data: null };
    });
    mockUseSystemTemplates.mockReset();
    mockUseSystemTemplates.mockReturnValue({
      data: [
        mockUseSystemTemplate("GREETING").data,
        mockUseSystemTemplate("SERVICE_INFO").data,
        ...[
          ["INFO", "정보 수집"], ["PRICE_INFO", "금액 및 계좌번호"],
          ["REMINDER", "상담 후 리마인더"], ["THANKS", "예약 완료"],
          ["SURVEY", "모니터링 설문"], ["CONTRACT_REMINDER", "계약서 작성 요청"],
        ].map(([templateKey, name]) => ({
          id: `system-${templateKey}`, templateKey, name, content: "",
          requiredVariables: [], customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
        })),
        {
          id: "system-service-end-notice",
          templateKey: "SERVICE_END_NOTICE",
          name: "서비스 종료 안내",
          description: "영수증 링크 안내",
          content: "{{name}} 산모님 영수증: {{receiptUrl}}",
          requiredVariables: [
            { key: "name", label: "산모명", type: "string", required: true },
            { key: "receiptUrl", label: "영수증 링크", type: "string", required: true },
          ],
          customVariables: [],
          updatedAt: "2026-06-04T00:00:00.000Z",
        },
      ].filter(Boolean),
      isError: false,
      isFetching: false,
      isLoading: false,
      isSuccess: true,
    });
    mockApiPost.mockReset();
    mockApiPost.mockResolvedValue({
      data: {
        provider: "aligo_sms",
        triggerType: "immediate",
        request: {
          receiver: "010-1234-5678",
          msgType: "SMS",
          testMode: false,
        },
        result: {
          resultCode: 1,
          message: "accepted",
          successCount: 1,
          errorCount: 0,
          msgType: "SMS",
        },
      },
    });
    mockClipboardWriteText.mockReset();
    mockClipboardWriteText.mockResolvedValue(undefined);
    mockSearchParams = new URLSearchParams();
  });

  it.each([
    ["GREETING", { kind: "system", key: "GREETING" }],
    ["user:branch-greeting", { kind: "branch", id: "branch-greeting" }],
    ["__custom__", undefined],
  ] as const)("preserves the selected reference for identical message text (%s)", async (templateId, templateRef) => {
    const body = "안녕하세요, 인천 아이미래로 입니다 :)";
    mockUseBranchTemplates.mockReturnValue([{ id: "branch-greeting", name: "인사 메시지", content: body }]);
    mockSearchParams = new URLSearchParams({ template: templateId });
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: body } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    const payload = mockApiPost.mock.calls[0]?.[1];
    expect(payload.message).toBe(body);
    expect(payload.templateRef).toEqual(templateRef);
    expect(mockDuplicateCheck.mock.calls[0]?.[1]).toEqual(payload);
  });

  it("splits template checks and sends and reuses the second recipient's key after an unknown result", async () => {
    const phones = ["010-1234-5678", "010-9999-0000", "010-9999-0011"];
    mockApiPost.mockResolvedValueOnce(validSmsResponse(phones[0]))
      .mockRejectedValueOnce(smsProblem("MESSAGE_SEND_UNCONFIRMED", "UNKNOWN"))
      .mockResolvedValueOnce(validSmsResponse(phones[2]))
      .mockResolvedValueOnce(validSmsResponse(phones[1]));
    renderPage();
    await addManualRecipient(phones.join(","));
    const sendButton = screen.getByRole("button", { name: "즉시 발송" });
    fireEvent.click(sendButton);
    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledTimes(3);
      expect(sendButton).toBeEnabled();
    });
    const original = mockApiPost.mock.calls.map(([, payload]) => payload);
    expect(original).toEqual(phones.map(receiver => expect.objectContaining({
      receiver, templateRef: { kind: "system", key: "GREETING" }, idempotencyKey: expect.any(String),
    })));
    expect(new Set(original.map(payload => payload.idempotencyKey)).size).toBe(3);
    expect(mockDuplicateCheck.mock.calls.map(([, payload]) => payload)).toEqual(original);
    fireEvent.click(sendButton);
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(4));
    expect(mockApiPost.mock.calls[3]?.[1]).toEqual(original[1]);
    expect(mockDuplicateCheck.mock.calls[3]?.[1]).toEqual(original[1]);
    expect(await screen.findByText("3건의 발송 요청이 접수되었습니다.")).toBeInTheDocument();
  });

  it.each([
    ["MESSAGE_SEND_UNCONFIRMED", "UNKNOWN"],
    ["MESSAGE_SEND_PARTIAL", "PARTIALLY_APPLIED"],
  ] as const)("locks edits after %s and retries only unconfirmed recipients", async (code, outcome) => {
    const phones = ["010-1234-5678", "010-9999-0000", "010-9999-0011"];
    mockApiPost.mockResolvedValueOnce(validSmsResponse(phones[0]))
      .mockRejectedValueOnce(smsProblem(code, outcome))
      .mockRejectedValueOnce(smsProblem("MESSAGE_SEND_NOT_STARTED", "NOT_APPLIED"))
      .mockResolvedValueOnce(validSmsResponse(phones[1]))
      .mockResolvedValueOnce(validSmsResponse(phones[2]));
    renderPage();
    await addManualRecipient(phones.join(","));
    const sendButton = screen.getByRole("button", { name: "즉시 발송" });
    const body = screen.getByLabelText<HTMLTextAreaElement>("메시지 본문");
    const originalBody = body.value;
    fireEvent.click(sendButton);
    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledTimes(3);
      expect(sendButton).toBeEnabled();
    });
    const original = mockApiPost.mock.calls.map(([, payload]) => payload);
    fireEvent.change(body, { target: { value: "다시 작성한 메시지" } });
    expect(sendButton).toBeDisabled();
    fireEvent.submit(body.closest("form")!);
    expect(mockApiPost).toHaveBeenCalledTimes(3);
    expect(mockDuplicateCheck).toHaveBeenCalledTimes(3);
    fireEvent.change(body, { target: { value: originalBody } });
    expect(sendButton).toBeEnabled();
    fireEvent.click(sendButton);
    expect(await screen.findByText("3건의 발송 요청이 접수되었습니다.")).toBeInTheDocument();
    expect(mockApiPost.mock.calls.slice(3).map(([, payload]) => payload)).toEqual(original.slice(1));
    expect(mockDuplicateCheck.mock.calls.slice(3).map(([, payload]) => payload)).toEqual(original.slice(1));
  });

  it("cancels server-confirmed duplicates without posting a send", async () => {
    mockDuplicateCheck.mockResolvedValue({ data: {
      checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91],
      latestSentAt: "2026-11-05T23:00:00.000Z", payloadHash: "hash-first",
    } });
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).toHaveBeenCalledWith("/message-deliveries/sms/duplicate-check",
      expect.objectContaining({ receiver: "010-1234-5678", idempotencyKey: expect.any(String) }),
      { params: { expectedBranchId: "branch-a" } });
  });

  it("keeps the duplicate count, timestamp and labels while closing", async () => {
    const original = window.getComputedStyle.bind(window);
    const style = jest.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const computed = original(element);
      if (element.getAttribute("data-component") === "mobile_messages_new_page_duplicate-confirmation") {
        // Radix reads a live animation name in the browser. JSDOM returns a snapshot.
        Object.defineProperty(computed, "animationName", {
          get: () => element.getAttribute("data-state") === "closed" ? "test-exit" : "none",
        });
      }
      return computed;
    });
    try {
      mockDuplicateCheck.mockResolvedValueOnce({ data: {
        checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91],
        latestSentAt: "2026-11-05T23:00:00.000Z", payloadHash: "hash-first",
      } });
      renderPage();
      await addManualRecipient("010-1234-5678");
      fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
      const title = "중복 발송을 확인해 주세요";
      const dialog = await screen.findByRole("dialog", { name: title });
      const copy = "동일한 메시지 1건이 확인되었습니다. 최근 발송: 2026-11-05T23:00:00.000Z. 다시 요청하시겠어요?";
      expect(dialog).toHaveAccessibleDescription(copy);
      fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));

      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute("data-state", "closed");
      const content = within(dialog);
      expect(content.getByText(copy)).toHaveClass("text-balance");
      expect(content.getByText(title)).toHaveClass("sr-only");
      expect(content.getByText("취소")).toBeInTheDocument();
      expect(content.getByText("확인 후 발송")).toBeInTheDocument();
      expect(mockApiPost).not.toHaveBeenCalled();
    } finally {
      style.mockRestore();
    }
  });

  it("shows and uses the next duplicate check after reopening", async () => {
    const firstCheck = { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91],
      latestSentAt: "2026-11-05T23:00:00.000Z", payloadHash: "hash-first" };
    const nextCheck = { checkedAt: "2026-11-06T00:01:00.000Z", matchIds: [92, 93],
      latestSentAt: "2026-11-05T23:30:00.000Z", payloadHash: "hash-next" };
    mockDuplicateCheck.mockResolvedValueOnce({ data: firstCheck }).mockResolvedValueOnce({ data: nextCheck });
    mockApiPost.mockResolvedValueOnce(validSmsResponse());
    renderPage();
    await addManualRecipient("010-1234-5678");
    const send = screen.getByRole("button", { name: "즉시 발송" });
    const title = "중복 발송을 확인해 주세요";
    fireEvent.click(send);
    const first = await screen.findByRole("dialog", { name: title });
    expect(first).toHaveAccessibleDescription("동일한 메시지 1건이 확인되었습니다. 최근 발송: 2026-11-05T23:00:00.000Z. 다시 요청하시겠어요?");
    fireEvent.click(within(first).getByRole("button", { name: "취소" }));

    fireEvent.click(send);
    const second = await screen.findByRole("dialog", { name: title });
    expect(second).toHaveAccessibleDescription("동일한 메시지 2건이 확인되었습니다. 최근 발송: 2026-11-05T23:30:00.000Z. 다시 요청하시겠어요?");
    fireEvent.click(within(second).getByRole("button", { name: "확인 후 발송" }));
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(mockApiPost.mock.calls[0][1].duplicateDecision).toEqual({
      confirmed: true, checkedAt: nextCheck.checkedAt, matchIds: nextCheck.matchIds, payloadHash: nextCheck.payloadHash,
    });
  });

  it("binds explicit confirmation to the server hash and rechecks a stale 409 before a second approval", async () => {
    const firstCheck = { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-first" };
    const freshCheck = { ...firstCheck, checkedAt: "2026-11-06T00:01:00.000Z", matchIds: [91, 92], payloadHash: "hash-fresh" };
    mockDuplicateCheck.mockResolvedValueOnce({ data: firstCheck }).mockResolvedValueOnce({ data: freshCheck });
    mockApiPost.mockRejectedValueOnce({ response: { status: 409, data: { code: "REQUEST_CONFLICT", ...freshCheck } } })
      .mockResolvedValueOnce(validSmsResponse());
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    fireEvent.click(await screen.findByRole("button", { name: "확인 후 발송" }));
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(2));
    expect(mockApiPost).toHaveBeenCalledTimes(1);
    expect(mockApiPost.mock.calls[0][1].duplicateDecision).toEqual({ confirmed: true,
      checkedAt: firstCheck.checkedAt, matchIds: [91], payloadHash: "hash-first" });
    const approve = await screen.findByRole("button", { name: "확인 후 발송" });
    await waitFor(() => expect(approve).toBeEnabled());
    fireEvent.click(approve);
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(2));
    expect(mockApiPost.mock.calls[1][1].duplicateDecision).toEqual({ confirmed: true,
      checkedAt: freshCheck.checkedAt, matchIds: [91, 92], payloadHash: "hash-fresh" });
    expect(mockApiPost.mock.calls[1][1].idempotencyKey).toBe(mockApiPost.mock.calls[0][1].idempotencyKey);
  });

  it("invalidates an open duplicate decision when its message changes", async () => {
    mockDuplicateCheck.mockResolvedValue({ data: { checkedAt: "2026-11-06T00:00:00.000Z",
      matchIds: [91], latestSentAt: null, payloadHash: "hash-first" } });
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await screen.findByRole("dialog");
    const firstKey = mockDuplicateCheck.mock.calls[0][1].idempotencyKey;
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "수정한 메시지" } });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mockApiPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(2));
    expect(mockDuplicateCheck.mock.calls[1][1].idempotencyKey).not.toBe(firstKey);
  });

  it("discards a read-only preflight when the recipient changes before it resolves", async () => {
    let resolveCheck: ((value: unknown) => void) | undefined;
    mockDuplicateCheck.mockImplementationOnce(() => new Promise((resolve) => { resolveCheck = resolve; }));
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /수신자 제거/ }));
    await act(async () => { resolveCheck?.({ data: { checkedAt: "2026-11-06T00:00:00.000Z",
      matchIds: [], latestSentAt: null, payloadHash: "stale-recipient-hash" } }); });
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not send when server duplicate admission is unavailable", async () => {
    mockDuplicateCheck.mockRejectedValueOnce(new Error("Network Error"));
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled());
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("retries a verified not-applied draft with the same body request key", async () => {
    mockApiPost.mockRejectedValueOnce(smsProblem("MESSAGE_SEND_NOT_STARTED", "NOT_APPLIED"))
      .mockResolvedValueOnce(validSmsResponse());
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(2));
    expect(mockApiPost.mock.calls[1][1].idempotencyKey).toBe(mockApiPost.mock.calls[0][1].idempotencyKey);
  });

  it("keeps the submitted branch and body captured while branch B queries replace branch A", async () => {
    let resolveSend: ((value: ReturnType<typeof validSmsResponse>) => void) | undefined;
    mockApiPost.mockImplementationOnce(() => new Promise((resolve) => { resolveSend = resolve; }));
    const view = renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "branch A snapshot" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    mockBranchId = "branch-b";
    view.rerender(<QueryClientProvider client={new QueryClient()}><NewMessagePage /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "branch B draft" } });
    expect(api.post).toHaveBeenCalledWith("/message-deliveries/sms",
      expect.objectContaining({ message: "branch A snapshot" }), { params: { expectedBranchId: "branch-a" } });
    await act(async () => { resolveSend?.(validSmsResponse()); });
    expect(screen.getByLabelText("메시지 본문")).toHaveValue("branch B draft");
    expect(mockApiPost).toHaveBeenCalledTimes(1);
  });

  it.each(["queued", "deferred", "canceled", "mixed"] as const)("displays literal %s queue status without fabricated provider success", async (outcome) => {
    mockApiPost.mockImplementationOnce((_url: string, payload: { receiver: string; idempotencyKey: string }) => {
      const statuses = outcome === "mixed" ? ["queued", "deferred", "canceled"] : [outcome];
      const phones = payload.receiver.split(",");
      return Promise.resolve({ data: { provider: "aligo_sms", triggerType: "immediate",
        request: { receiver: payload.receiver, msgType: "AUTO", testMode: false, idempotencyKey: payload.idempotencyKey },
        outcome, items: statuses.map((status, index) => ({ jobId: `job-${index}`, messageLogId: index + 1,
          recipientPhone: phones[index], status, scheduledAt: "2026-11-07T00:00:00.000Z", reason: status === "queued" ? null : "QUIET_HOURS" })) } });
    });
    renderPage();
    if (outcome === "mixed") {
      await openTemplateSelect();
      fireEvent.click(screen.getByRole("option", { name: "직접 작성" }));
      fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "다중 수신자 예약" } });
    }
    await addManualRecipient(outcome === "mixed" ? "010-1234-5678,010-1111-2222,010-3333-4444" : "010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    const summary = await screen.findByText(/대기 \d건 · 보류 \d건 · 취소 \d건/);
    expect(summary).toHaveTextContent("010-1234-5678");
    expect(summary).toHaveTextContent("2026-11-07T00:00:00.000Z");
    expect(screen.queryByText("메시지 발송 요청이 접수되었습니다.")).not.toBeInTheDocument();
    if (outcome !== "queued") expect(summary).toHaveTextContent("QUIET_HOURS");
  });

  it("rejects a queue payload with a legacy result instead of falling back to success", async () => {
    mockApiPost.mockResolvedValueOnce({ data: { ...validSmsResponse().data, outcome: "queued", items: [] } });
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    expect(await screen.findByText("에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.")).toBeInTheDocument();
    expect(screen.queryByText("다시 실행하기 전에 작업 상태를 확인해 주세요.")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "발송 상태·내역 확인" })).toHaveAttribute("href", "/messages/history");
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeDisabled();
  });

  it("refreshes route-provided message body when search params change in place", () => {
    mockSearchParams = new URLSearchParams({
      body: "첫 번째 템플릿 본문",
      template: "service-start-d-1",
    });

    const { rerender } = renderPage();
    expect(screen.getByLabelText("메시지 본문")).toHaveValue("첫 번째 템플릿 본문");

    mockSearchParams = new URLSearchParams({
      body: "두 번째 템플릿 본문",
      template: "visit-change",
    });
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <NewMessagePage />
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText("메시지 본문")).toHaveValue("두 번째 템플릿 본문");
  });

  it("shows the message section navigation without a back button", () => {
    const { container } = renderPage();
    const listCard = container.querySelector('[data-component="mobile_messages_new_page_screen_form_scroll_list-card"]');

    expect(screen.getByRole("button", { name: "전송하기" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(listCard).toContainElement(
      container.querySelector('[data-component="mobile_messages_new_page_screen_form_scroll_list-card_header"]'),
    );
    expect(listCard).toContainElement(
      container.querySelector('[data-component="mobile_messages_new_page_screen_form_scroll_list-card_body"]'),
    );
    expect(screen.getByText("새 메시지")).toHaveClass("list-title-text");
    expect(container.querySelector('[data-component="mobile_messages_new_page_screen_form_scroll_list-card_header"]')).toContainElement(
      screen.getByRole("button", { name: "즉시 발송" }),
    );
    expect(screen.queryByRole("button", { name: "메시지 목록으로 돌아가기" }))
      .not.toBeInTheDocument();
  });

  it("groups the recipient, template, variables, and body sections in one form card", () => {
    const { container } = renderPage();
    const formCards = container.querySelectorAll('[data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card"]');
    const formCard = formCards[0];

    expect(formCards).toHaveLength(1);
    expect(formCard?.firstElementChild).not.toHaveClass("p-6", "pt-0");
    expect(formCard).toContainElement(
      container.querySelector('[data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient"]'),
    );
    expect(formCard).toContainElement(
      container.querySelector('[data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_template"]'),
    );
    expect(formCard).toContainElement(
      container.querySelector('[data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body"]'),
    );
  });

  it("orders the send fields like the frontend form with template selection first", () => {
    const { container } = renderPage();
    const orderedSections = Array.from(
      container.querySelectorAll(
        '[data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_template"], [data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient"], [data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body"]',
      ),
    ).map((element) => element.getAttribute("data-component"));

    expect(orderedSections).toEqual([
      `${FORM_CARD_CONTENT}_template`,
      `${FORM_CARD_CONTENT}_recipient`,
      `${FORM_CARD_CONTENT}_message-body`,
    ]);
    expect(screen.getByLabelText(/휴대 전화번호/)).toHaveAttribute("placeholder", "010-1234-5678");
    expect(screen.getByLabelText(/휴대 전화번호/)).toHaveAttribute(
      "data-component",
      `${FORM_CARD_CONTENT}_recipient_row_autocomplete_input`,
    );
    expect(screen.queryByLabelText(/산모님 성함/)).not.toBeInTheDocument();
  });

  it("submits new messages through the SMS channel", async () => {
    renderPage();

    const bodyInput = screen.getByLabelText("메시지 본문");
    await addManualRecipient("010-1234-5678");
    fireEvent.change(bodyInput, { target: { value: "테스트 발송 본문" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({
          msgType: "AUTO",
          receiver: "010-1234-5678",
        }),
      );
    });
  });

  it("uses one idempotency key for a synchronous double submit", async () => {
    let resolveRequest: ((value: ReturnType<typeof validSmsResponse>) => void) | undefined;
    mockApiPost.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );

    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "중복 방지 테스트" } });

    const sendButton = screen.getByRole("button", { name: "즉시 발송" });
    fireEvent.click(sendButton);
    fireEvent.click(sendButton);

    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    const submittedPayload = mockApiPost.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(submittedPayload.idempotencyKey).toEqual(expect.any(String));

    resolveRequest?.(validSmsResponse());
    await waitFor(() => {
      expect(screen.getByText("메시지 발송 요청이 접수되었습니다.")).toBeInTheDocument();
    });
  });

  it.each([
    ["unknown", "MESSAGE_SEND_UNCONFIRMED", "UNKNOWN"],
    ["partial", "MESSAGE_SEND_PARTIAL", "PARTIALLY_APPLIED"],
  ] as const)("keeps the draft and blocks edits after a %s result", async (_label, code, outcome) => {
    mockApiPost.mockRejectedValueOnce(smsProblem(code, outcome));

    const { container } = renderPage();
    await addManualRecipient("010-1234-5678");
    const bodyInput = screen.getByLabelText("메시지 본문");
    fireEvent.change(bodyInput, { target: { value: "확인 전까지 보존할 본문" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    const expectedError = code === "MESSAGE_SEND_UNCONFIRMED"
      ? "문자 발송 결과를 확인할 수 없어 발송 기록을 먼저 확인해 주세요."
      : "일부 문자만 접수되어 전체 재발송 전에 발송 내역을 확인해 주세요.";
    expect(await screen.findByText(expectedError)).toBeInTheDocument();
    fireEvent.change(bodyInput, { target: { value: "수정한 본문" } });
    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    expect(mockApiPost).toHaveBeenCalledTimes(1);
    expect(bodyInput).toHaveValue("수정한 본문");
    expect(screen.getByRole("link", { name: "발송 상태·내역 확인" })).toHaveAttribute(
      "href",
      "/messages/history",
    );
    expect(screen.getByText("sms-request-123")).toBeInTheDocument();
  });

  it("treats a malformed successful payload as unknown and preserves the draft", async () => {
    mockApiPost.mockResolvedValueOnce({ data: {} });

    const { container } = renderPage();
    await addManualRecipient("010-1234-5678");
    const bodyInput = screen.getByLabelText("메시지 본문");
    fireEvent.change(bodyInput, { target: { value: "형식 확인 본문" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(screen.getByText("에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.")).toBeInTheDocument();
    });
    expect(screen.queryByText("메시지 발송 요청이 접수되었습니다.")).not.toBeInTheDocument();
    fireEvent.change(bodyInput, { target: { value: "형식 확인 수정 본문" } });
    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    expect(mockApiPost).toHaveBeenCalledTimes(1);
    expect(bodyInput).toHaveValue("형식 확인 수정 본문");
  });

  it.each([
    ["missing success count", { successCount: undefined }],
    ["negative success count", { successCount: -1 }],
    ["fractional success count", { successCount: 0.5 }],
    ["missing error count", { errorCount: undefined }],
    ["negative error count", { errorCount: -1 }],
    ["fractional error count", { errorCount: 0.5 }],
  ] as Array<[string, Record<string, unknown>]>)
  ("treats a %s as unknown and blocks another send", async (_label, resultOverrides) => {
    mockApiPost.mockResolvedValueOnce(validSmsResponse(undefined, resultOverrides));

    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "카운터 검증 본문" } });
    const sendButton = screen.getByRole("button", { name: "즉시 발송" });
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(screen.getByText("에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.")).toBeInTheDocument();
    });
    expect(sendButton).toBeDisabled();
    expect(screen.queryByText("메시지 발송 요청이 접수되었습니다.")).not.toBeInTheDocument();
  });

  it("requires accepted counters to cover every submitted recipient", async () => {
    mockApiPost.mockResolvedValueOnce(
      validSmsResponse("010-1234-5678,010-9999-0000", { successCount: 1, errorCount: 0 }),
    );

    renderPage();
    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "직접 작성" }));
    await addManualRecipient("010-1234-5678,010-9999-0000");
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "다중 수신자 카운터 검증" } });
    const sendButton = screen.getByRole("button", { name: "즉시 발송" });
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(screen.getByText("에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.")).toBeInTheDocument();
    });
    expect(sendButton).toBeDisabled();
    expect(screen.queryByText("메시지 발송 요청이 접수되었습니다.")).not.toBeInTheDocument();
  });

  it("requires the provider response recipient count to match the submission", async () => {
    mockApiPost.mockResolvedValueOnce(
      validSmsResponse("010-1234-5678", { successCount: 2, errorCount: 0 }),
    );

    renderPage();
    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "직접 작성" }));
    await addManualRecipient("010-1234-5678,010-9999-0000");
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "응답 수신자 검증" } });
    const sendButton = screen.getByRole("button", { name: "즉시 발송" });
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(screen.getByText("에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.")).toBeInTheDocument();
    });
    expect(sendButton).toBeDisabled();
    expect(screen.queryByText("메시지 발송 요청이 접수되었습니다.")).not.toBeInTheDocument();
  });

  it("accepts a successful response when counters and response recipient count match the submission", async () => {
    mockApiPost.mockResolvedValueOnce(
      validSmsResponse("01012345678,01099990000", { successCount: 2, errorCount: 0 }),
    );

    renderPage();
    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "직접 작성" }));
    await addManualRecipient("010-1234-5678,010-9999-0000");
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "다중 수신자 정상 발송" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(screen.getByText("메시지 발송 요청이 접수되었습니다.")).toBeInTheDocument();
    });
    expect(mockApiPost).toHaveBeenCalledTimes(1);
  });

  it("rotates the idempotency key after a not-started correction", async () => {
    mockApiPost
      .mockRejectedValueOnce(smsProblem("MESSAGE_SEND_NOT_STARTED", "NOT_APPLIED"))
      .mockResolvedValueOnce(validSmsResponse());

    renderPage();
    await addManualRecipient("010-1234-5678");
    const bodyInput = screen.getByLabelText("메시지 본문");
    fireEvent.change(bodyInput, { target: { value: "첫 시도" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    const firstKey = (mockApiPost.mock.calls[0]?.[1] as Record<string, unknown>).idempotencyKey;
    await waitFor(() => expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled());

    fireEvent.change(bodyInput, { target: { value: "보정 후 새 시도" } });
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(screen.getByText("메시지 발송 요청이 접수되었습니다.")).toBeInTheDocument();
    });
    const secondKey = (mockApiPost.mock.calls[1]?.[1] as Record<string, unknown>).idempotencyKey;
    expect(secondKey).toEqual(expect.any(String));
    expect(secondKey).not.toBe(firstKey);
  });

  it("requires a correction before retrying a rejected request", async () => {
    mockApiPost
      .mockRejectedValueOnce(smsProblem("MESSAGE_SEND_REJECTED", "FAILED"))
      .mockResolvedValueOnce(validSmsResponse());

    renderPage();
    await addManualRecipient("010-1234-5678");
    const bodyInput = screen.getByLabelText("메시지 본문");
    fireEvent.change(bodyInput, { target: { value: "거부된 본문" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeDisabled();
    fireEvent.submit(document.querySelector("form") as HTMLFormElement);
    expect(mockApiPost).toHaveBeenCalledTimes(1);

    fireEvent.change(bodyInput, { target: { value: "수정 후 재시도" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(screen.getByText("메시지 발송 요청이 접수되었습니다.")).toBeInTheDocument());
    expect(mockApiPost).toHaveBeenCalledTimes(2);
  });

  it("restores the selected template body with empty variables after sending", async () => {
    renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "서비스 안내" }));

    const recipientNameInput = screen.getByLabelText(/산모님 성함/);
    fireEvent.focus(recipientNameInput);
    fireEvent.change(recipientNameInput, { target: { value: "박서연" } });
    fireEvent.click(await screen.findByText("박서연"));
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(screen.getByLabelText("메시지 본문")).toHaveValue(
        "{{name}} 산모님~♡\n서비스 시작일: {{serviceDate}}\n산후관리서비스 관련 안내사항을 보내드립니다 :)",
      );
    });
  });

  it("excludes decimal client ids from the delivery payload", async () => {
    mockSearchParams = new URLSearchParams({ clientId: "1.2" });

    renderPage();
    const bodyInput = screen.getByLabelText("메시지 본문");
    await addManualRecipient("010-9999-0000");
    fireEvent.change(bodyInput, { target: { value: "본문" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.not.objectContaining({
          clientId: expect.anything(),
        }),
      );
    });
  });

  it("prefills the customer recipient from a valid client id", async () => {
    mockSearchParams = new URLSearchParams({ clientId: "7" });

    renderPage();

    expect(await screen.findByRole("button", { name: "박서연 수신자 제거" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({
          receiver: "010-7777-8888",
          clientId: 7,
          recipientName: "박서연",
        }),
      );
    });
  });

  it("seeds the recipient chip and name variable once the deep-linked client resolves late", async () => {
    mockSearchParams = new URLSearchParams({ clientId: "7" });
    mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });

    const { rerender } = renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "서비스 안내" }));

    expect(screen.queryByRole("button", { name: "박서연 수신자 제거" })).not.toBeInTheDocument();
    expect(
      (screen.getByLabelText("메시지 본문") as HTMLTextAreaElement).value,
    ).not.toContain("박서연");

    mockUseAllClients.mockReturnValue({ data: mockClients, isLoading: false });
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <NewMessagePage />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("button", { name: "박서연 수신자 제거" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByLabelText("메시지 본문")).toHaveValue(
        // The link client is filled from her record as a pick is, the service date included.
        "박서연 산모님~♡\n서비스 시작일: 2026. 06. 10.\n산후관리서비스 관련 안내사항을 보내드립니다 :)",
      );
    });
  });

  it("surfaces the missing-phone warning once a deep-linked client without a phone resolves late", async () => {
    mockSearchParams = new URLSearchParams({ clientId: "7" });
    mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });

    const { rerender } = renderPage();

    expect(receiverSlot()).not.toHaveTextContent("연락처가 없는 고객이에요");

    mockUseAllClients.mockReturnValue({
      data: [{ ...mockClients[0], phone: "" }],
      isLoading: false,
    });
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <NewMessagePage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(receiverSlot()).toHaveTextContent("연락처가 없는 고객이에요");
    });
  });

  it("does not re-add a deep-linked recipient the user removed when the client list refetches", async () => {
    mockSearchParams = new URLSearchParams({ clientId: "7" });
    mockUseAllClients.mockReturnValue({ data: mockClients, isLoading: false });

    const { rerender } = renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "박서연 수신자 제거" }));
    expect(screen.queryByRole("button", { name: "박서연 수신자 제거" })).not.toBeInTheDocument();

    mockUseAllClients.mockReturnValue({
      data: mockClients.map((client) => ({ ...client })),
      isLoading: false,
    });
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <NewMessagePage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "박서연 수신자 제거" })).not.toBeInTheDocument();
    });
  });

  it("blocks submissions with more than 50 recipients", async () => {
    renderPage();

    const tooManyRecipients = Array.from({ length: 51 }, (_, index) => (
      `010-0000-${String(index + 1).padStart(4, "0")}`
    )).join(",");

    const receiverInput = screen.getByLabelText(/휴대 전화번호/);
    fireEvent.focus(receiverInput);
    fireEvent.change(receiverInput, { target: { value: tooManyRecipients } });
    fireEvent.keyDown(receiverInput, { key: "Enter" });

    // The limit is a problem with the receiver field, so it shows in that field's label-row slot.
    await waitFor(() => {
      expect(receiverSlot()).toHaveTextContent("수신자는 최대 50명까지예요");
    });
    expect(screen.queryByText("수신자는 한 번에 최대 50명까지 선택할 수 있어요.")).not.toBeInTheDocument();
    expect(mockApiPost).not.toHaveBeenCalled();
  });

  it.each(["010-1234-56789", "010-1234-567", "010-1234-5678x"])(
    "rejects an invalid manual recipient before formatting or sending (%s)",
    async (value) => {
      renderPage();

      const receiverInput = screen.getByLabelText(/휴대 전화번호/);
      fireEvent.focus(receiverInput);
      fireEvent.change(receiverInput, { target: { value } });
      fireEvent.keyDown(receiverInput, { key: "Enter" });

      await waitFor(() => {
        expect(receiverSlot()).toHaveTextContent("010-1234-5678로 입력해 주세요");
      });
      expect(screen.queryByText(/기존 고객이 없으면/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /수신자 제거/ })).not.toBeInTheDocument();
      expect(mockApiPost).not.toHaveBeenCalled();
    },
  );

  it("validates a country-code manual recipient before storing the formatted chip", async () => {
    renderPage();

    await addManualRecipient("+82 10 1234 5678");

    expect(screen.getByRole("button", { name: "010-1234-5678 수신자 제거" })).toBeInTheDocument();
    expect(mockApiPost).not.toHaveBeenCalled();
  });

  it("adds an existing client recipient from autocomplete", async () => {
    renderPage();

    const receiverInput = screen.getByLabelText(/휴대 전화번호/);
    const bodyInput = screen.getByLabelText("메시지 본문");

    fireEvent.focus(receiverInput);
    fireEvent.change(receiverInput, { target: { value: "박서연" } });
    fireEvent.click(await screen.findByText("박서연"));
    fireEvent.change(bodyInput, { target: { value: "고객 선택 발송" } });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({
          receiver: "010-7777-8888",
          clientId: 7,
          recipientName: "박서연",
        }),
      );
    });
  });

  it("opens the recipient dropdown when the receiver input is clicked", () => {
    renderPage();

    fireEvent.click(screen.getByLabelText(/휴대 전화번호/));

    expect(
      screen.getByTestId(
        "mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row_autocomplete_dropdown",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("박서연")).toBeInTheDocument();
  });

  it("starts with the greeting template selected by default", () => {
    renderPage();

    expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("인사 메시지");
    expect(screen.getByLabelText("메시지 본문")).toHaveValue("안녕하세요, 인천 아이미래로 입니다 :)");
  });

  it("copies the current message body from the body header", () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "복사" }));

    expect(mockClipboardWriteText).toHaveBeenCalledWith("안녕하세요, 인천 아이미래로 입니다 :)");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps immediate send pressable and explains the missing recipient in its slot when pressed", async () => {
    renderPage();

    const sendButton = screen.getByRole("button", { name: "즉시 발송" });
    expect(sendButton).toBeEnabled();
    expect(receiverSlot()).toBeEmptyDOMElement();

    // Pressing the button (not submitting the form) is what reveals the reason.
    fireEvent.click(sendButton);

    expect(receiverSlot()).toHaveTextContent("수신자를 추가해 주세요");
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(sendButton).toBeEnabled();
    // The first problem takes the focus.
    expect(document.activeElement).toBe(document.getElementById("receiver"));
    expect(document.getElementById("receiver")).toHaveAttribute("aria-describedby", receiverSlot().id);

    await addManualRecipient("010-1234-5678");

    expect(receiverSlot()).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
  });

  it("reveals a body problem in the body slot and focuses it when pressed", async () => {
    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "" } });

    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    const bodySlot = document.getElementById("body-message");
    expect(bodySlot).toHaveTextContent("본문을 입력해 주세요");
    expect(document.activeElement).toBe(document.getElementById("body"));
    expect(mockApiPost).not.toHaveBeenCalled();
  });

  it.each([
    ["denied", { isLoading: false, needsSenderApproval: true }],
    ["loading", { isLoading: true, needsSenderApproval: false }],
  ])("keeps maker available but blocks send navigation, action and submission when approval is %s", async (_label, permission) => {
    mockUseMessagesPermissionGuard.mockReturnValue(permission);
    const { container } = renderPage();

    expect(screen.getByText("새 메시지")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "전송하기" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "메시지 제작" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "설정" })).toBeEnabled();
    expect(container.querySelector('[data-loading="true"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "전송하기" }));
    expect(mockPush).not.toHaveBeenCalled();

    // Reuse existing fixture data to rule out missing-recipient validation.
    const receiver = screen.getByLabelText(/휴대 전화번호/);
    fireEvent.focus(receiver);
    fireEvent.change(receiver, { target: { value: mockClients[0]!.name } });
    fireEvent.click(await screen.findByText(mockClients[0]!.name));
    expect(await screen.findByRole("button", { name: `${mockClients[0]!.name} 수신자 제거` })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "QA-발송 차단 확인" } });
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText("메시지 본문").closest("form") as HTMLFormElement);
    await act(async () => {});
    expect(api.post).not.toHaveBeenCalled();
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).not.toHaveBeenCalled();
  });

  it("does not show the draft save action", () => {
    renderPage();

    expect(screen.queryByRole("button", { name: "임시저장" })).not.toBeInTheDocument();
  });

  it("does not expose channel selection on the new message form", () => {
    renderPage();

    expect(screen.queryByText("채널")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "알림톡" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "SMS" })).not.toBeInTheDocument();
  });

  it("loads the greeting template from the template dropdown", async () => {
    renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "인사 메시지" }));

    expect(screen.getByLabelText("메시지 본문")).toHaveValue("안녕하세요, 인천 아이미래로 입니다 :)");
  });

  it("includes the service information template in the template dropdown", async () => {
    const { container } = renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "서비스 안내" }));

    expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("서비스 안내");
    expect(screen.getByLabelText(/산모님 성함/)).toHaveAttribute(
      "data-component",
      `${FORM_CARD_CONTENT}_recipient_name-row_autocomplete_input`,
    );
    expect(screen.getByLabelText(/휴대 전화번호/)).toHaveAttribute(
      "data-component",
      `${FORM_CARD_CONTENT}_recipient_row_input`,
    );
    expect(screen.getByLabelText(/서비스 시작일/)).toBeInTheDocument();
    expect(
      Array.from(
        container.querySelectorAll(
          '[data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-row"], [data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row"]',
        ),
      ).map((element) => element.getAttribute("data-component")),
    ).toEqual([
      `${FORM_CARD_CONTENT}_recipient_name-row`,
      `${FORM_CARD_CONTENT}_recipient_row`,
    ]);

    fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "김지니" } });
    fireEvent.change(screen.getByLabelText(/서비스 시작일/), { target: { value: "2026. 06. 10." } });

    expect(screen.getByLabelText("메시지 본문")).toHaveValue(
      "김지니 산모님~♡\n서비스 시작일: 2026. 06. 10.\n산후관리서비스 관련 안내사항을 보내드립니다 :)",
    );
  });

  it("uses the shared mobile input specification for message text fields", async () => {
    renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "서비스 안내" }));

    for (const input of [
      screen.getByLabelText(/휴대 전화번호/),
      screen.getByLabelText(/산모님 성함/),
      screen.getByLabelText(/서비스 시작일/),
    ]) {
      expect(input).toHaveAttribute("data-source-component", "Input");
      expect(input).toHaveClass(
        "h-[44px]",
        "rounded-[12px]",
        "border-[1.5px]",
        "px-[14px]",
        "py-0",
        "text-base",
      );
    }
  });

  it("includes successful server-provided supported templates in the template dropdown", async () => {
    renderPage();

    await openTemplateSelect();

    expect(screen.getByRole("option", { name: "정보 수집" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "금액 및 계좌번호" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "상담 후 리마인더" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "예약 완료" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "모니터링 설문" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "계약서 작성 요청" })).toBeInTheDocument();
  });

  it("includes the server-provided service end notice in the template dropdown", async () => {
    renderPage();

    await openTemplateSelect();

    expect(screen.getByRole("option", { name: "서비스 종료 안내" })).toBeInTheDocument();
  });

  it.each([
    {
      name: "the system template catalog is still loading",
      query: {
        data: undefined,
        isError: false,
        isFetching: true,
        isLoading: true,
        isSuccess: false,
      },
    },
    {
      name: "the resolved catalog is missing the requested template",
      query: {
        data: [],
        isError: false,
        isFetching: false,
        isLoading: false,
        isSuccess: true,
      },
    },
  ])("fails closed for a service end deep link when $name", async ({ query }) => {
    mockSearchParams = new URLSearchParams({
      template: "SERVICE_END_NOTICE",
      body: "박서연 산모님 영수증 안내",
      clientId: "7",
    });
    mockUseSystemTemplates.mockReturnValue(query);

    renderPage();
    const submitButton = screen.getByRole("button", { name: "즉시 발송" });

    expect(submitButton).toBeEnabled();
    fireEvent.click(submitButton);

    // The problem belongs to the template field, so it shows in that field's label-row slot.
    await waitFor(() => {
      expect(document.getElementById("template-select-message")).toHaveTextContent("템플릿을 불러오는 중이에요");
    });
    expect(mockApiPost).not.toHaveBeenCalledWith("/receipt-links/prepare", expect.anything());
    expect(mockApiPost).not.toHaveBeenCalledWith("/message-deliveries/sms", expect.anything());
  });

  it.each([
    ["contract_not_signed", "계약서 서명이 필요해요"],
    ["pdf_unavailable", "계약서 PDF를 불러올 수 없어요"],
  ])("shows the %s preparation reason in the receiver slot without submitting", async (reason, message) => {
    mockApiPost.mockRejectedValue({ response: { data: { reason } } });
    renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "서비스 종료 안내" }));
    const recipientNameInput = screen.getByLabelText(/산모님 성함/);
    expect(recipientNameInput).toHaveAttribute("aria-describedby", "recipient-name-message");
    expect(document.getElementById("recipient-name-message")).toBeInTheDocument();
    fireEvent.focus(recipientNameInput);
    fireEvent.change(recipientNameInput, { target: { value: "박서연" } });
    fireEvent.click(await screen.findByText("박서연"));

    await waitFor(() => {
      expect(receiverSlot()).toHaveTextContent(message);
    });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    expect(receiverSlot()).toHaveTextContent(message);
    expect(mockApiPost).not.toHaveBeenCalledWith("/receipt-links/send", expect.anything());
    expect(mockApiPost).not.toHaveBeenCalledWith("/message-deliveries/sms", expect.anything());
  });

  it("prepares and sends the service end notice with the selected client identity", async () => {
    mockApiPost.mockImplementation((url: string) => {
      if (url === "/receipt-links/prepare") {
        return Promise.resolve({
          data: {
            clientId: 7,
            clientName: "박서연",
            recipientPhone: "01077778888",
            documentId: "doc-7",
            receiptUrl: "https://m.admin.babyjamjam.com/receipt/receipt-7",
            expiresAt: "2026-09-24T00:00:00.000Z",
          },
        });
      }
      if (url === "/receipt-links/send") {
        return Promise.resolve({ data: { jobId: "job-7", clientName: "박서연" } });
      }
      return Promise.resolve({ data: { result: { resultCode: 1, errorCount: 0 } } });
    });
    renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "서비스 종료 안내" }));

    const recipientNameInput = screen.getByLabelText(/산모님 성함/);
    fireEvent.focus(recipientNameInput);
    fireEvent.change(recipientNameInput, { target: { value: "박서연" } });
    fireEvent.click(await screen.findByText("박서연"));

    await waitFor(() => {
      expect(screen.getByLabelText("메시지 본문")).toHaveValue(
        "박서연 산모님 영수증: https://m.admin.babyjamjam.com/receipt/receipt-7",
      );
      expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith("/receipt-links/send", {
        documentId: "doc-7",
        clientId: 7,
        recipientPhone: "01077778888",
      });
    });
    expect(mockApiPost).not.toHaveBeenCalledWith(
      "/message-deliveries/sms",
      expect.anything(),
    );
  });

  it("allows retrying a receipt-link send after a definitive preflight 4xx", async () => {
    let sendAttempts = 0;
    mockApiPost.mockImplementation((url: string) => {
      if (url === "/receipt-links/prepare") {
        return Promise.resolve({
          data: {
            clientId: 7,
            clientName: "박서연",
            recipientPhone: "01077778888",
            documentId: "doc-7",
            receiptUrl: "https://m.admin.babyjamjam.com/receipt/receipt-7",
            expiresAt: "2026-09-24T00:00:00.000Z",
          },
        });
      }
      if (url === "/receipt-links/send") {
        sendAttempts += 1;
        if (sendAttempts === 1) {
          return Promise.reject({
            response: {
              status: 400,
              data: {
                reason: "recipient_mismatch",
                message: "산모 정보가 변경되었습니다. 산모를 다시 선택해 주세요",
              },
            },
          });
        }
        return Promise.resolve({ data: { jobId: "job-7", clientName: "박서연" } });
      }
      return Promise.resolve({ data: {} });
    });

    renderPage();
    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "서비스 종료 안내" }));

    const recipientNameInput = screen.getByLabelText(/산모님 성함/);
    fireEvent.focus(recipientNameInput);
    fireEvent.change(recipientNameInput, { target: { value: "박서연" } });
    fireEvent.click(await screen.findByText("박서연"));

    const sendButton = screen.getByRole("button", { name: "즉시 발송" });
    await waitFor(() => expect(receiverSlot()).toBeEmptyDOMElement());
    fireEvent.click(sendButton);

    expect(await screen.findByText("산모 정보가 변경되었습니다. 산모를 다시 선택해 주세요")).toBeInTheDocument();
    expect(sendButton).toBeEnabled();

    fireEvent.click(sendButton);
    await waitFor(() => {
      expect(screen.getByText("서비스 종료 안내 발송 요청이 접수되었습니다.")).toBeInTheDocument();
    });
    expect(sendAttempts).toBe(2);
  });

  it.each(["UNKNOWN", "PARTIALLY_APPLIED"] as const)(
    "keeps a receipt-link send locked when a 4xx has an explicit %s outcome",
    async (outcome) => {
      const problem = createProblemDetails({
        code: "VALIDATION_FAILED",
        requestId: `receipt-ambiguous-${outcome.toLowerCase()}`,
        status: 400,
        outcome,
      });
      mockReceiptLinkSendFailure({ response: { status: 400, data: problem } });

      const sendButton = await renderPreparedServiceEndNotice();
      fireEvent.click(sendButton);

      expect(await screen.findByText("영수증 문자 발송에 실패했어요. 잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
      expect(sendButton).toBeDisabled();
    },
  );

  it("keeps a receipt-link send locked when a 4xx requires CHECK_STATUS recovery", async () => {
    const problem = createProblemDetails({
      code: "VALIDATION_FAILED",
      requestId: "receipt-ambiguous-check-status",
      status: 400,
      outcome: "FAILED",
      recovery: { action: "CHECK_STATUS", retry: { mode: "NEVER" } },
    });
    mockReceiptLinkSendFailure({ response: { status: 400, data: problem } });

    const sendButton = await renderPreparedServiceEndNotice();
    fireEvent.click(sendButton);

    expect(await screen.findByText("영수증 문자 발송에 실패했어요. 잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
    expect(sendButton).toBeDisabled();
  });

  it("keeps a receipt-link send locked when the server returns a 5xx", async () => {
    mockReceiptLinkSendFailure({ response: { status: 500, data: { error: "internal" } } });

    const sendButton = await renderPreparedServiceEndNotice();
    fireEvent.click(sendButton);

    expect(await screen.findByText("영수증 문자 발송에 실패했어요. 잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
    expect(sendButton).toBeDisabled();
  });

  it("keeps a receipt-link send locked when the request fails without a response", async () => {
    mockReceiptLinkSendFailure(new Error("network down"));

    const sendButton = await renderPreparedServiceEndNotice();
    fireEvent.click(sendButton);

    expect(await screen.findByText("영수증 문자 발송에 실패했어요. 잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
    expect(sendButton).toBeDisabled();
  });

  it("keeps the latest client when service end preparations resolve out of order", async () => {
    const replacementClient: Client = {
      ...mockClients[0]!,
      id: 8,
      name: "이수빈",
      phone: "01099998888",
    };
    mockUseAllClients.mockReturnValue({
      data: [...mockClients, replacementClient],
      isLoading: false,
    });
    mockSearchParams = new URLSearchParams({
      template: "SERVICE_END_NOTICE",
      clientId: "7",
    });

    let resolveFirstPreparation: (value: unknown) => void = () => undefined;
    let resolveSecondPreparation: (value: unknown) => void = () => undefined;
    mockApiPost.mockImplementation((url: string, payload: { clientId?: number }) => {
      if (url !== "/receipt-links/prepare") {
        return Promise.resolve({ data: { jobId: "job-8", clientName: "이수빈" } });
      }
      return new Promise((resolve) => {
        if (payload.clientId === 7) {
          resolveFirstPreparation = resolve;
        } else {
          resolveSecondPreparation = resolve;
        }
      });
    });
    renderPage();

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith("/receipt-links/prepare", { clientId: 7 });
    });

    const recipientNameInput = screen.getByLabelText(/산모님 성함/);
    fireEvent.focus(recipientNameInput);
    fireEvent.change(recipientNameInput, { target: { value: "이수빈" } });
    fireEvent.click(await screen.findByText("이수빈"));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith("/receipt-links/prepare", { clientId: 8 });
    });

    await act(async () => {
      resolveSecondPreparation({
        data: {
          clientId: 8,
          clientName: "이수빈",
          recipientPhone: "01099998888",
          documentId: "doc-8",
          receiptUrl: "https://m.admin.babyjamjam.com/receipt/receipt-8",
          expiresAt: "2026-09-24T00:00:00.000Z",
        },
      });
    });
    await waitFor(() => {
      expect(screen.getByLabelText("메시지 본문")).toHaveValue(
        "이수빈 산모님 영수증: https://m.admin.babyjamjam.com/receipt/receipt-8",
      );
    });

    await act(async () => {
      resolveFirstPreparation({
        data: {
          clientId: 7,
          clientName: "박서연",
          recipientPhone: "01077778888",
          documentId: "doc-7",
          receiptUrl: "https://m.admin.babyjamjam.com/receipt/receipt-7",
          expiresAt: "2026-09-24T00:00:00.000Z",
        },
      });
    });

    expect(screen.getByLabelText("메시지 본문")).toHaveValue(
      "이수빈 산모님 영수증: https://m.admin.babyjamjam.com/receipt/receipt-8",
    );
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith("/receipt-links/send", {
        documentId: "doc-8",
        clientId: 8,
        recipientPhone: "01099998888",
      });
    });
  });

  it("omits the whole name-search dropdown for a nonmatch while preserving template interpolation", async () => {
    const { container } = renderPage();
    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "예약 완료" }));
    const input = screen.getByLabelText(/산모님 성함/);
    const autocomplete = `${FORM_CARD_CONTENT}_recipient_name-row_autocomplete`;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "등록되지 않은 산모" } });

    expect(container.querySelector(`[data-component="${autocomplete}_dropdown"]`)).not.toBeInTheDocument();
    expect(container.querySelector(`[data-component="${autocomplete}_empty"]`)).not.toBeInTheDocument();
    expect(input).toHaveAttribute("data-state", "closed");
    expect(input).toHaveValue("등록되지 않은 산모");
    expect((screen.getByLabelText("메시지 본문") as HTMLTextAreaElement).value).toContain("등록되지 않은 산모 산모님");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByRole("button", { name: /수신자 제거/ })).not.toBeInTheDocument();
    expect(input).toHaveValue("등록되지 않은 산모");

    fireEvent.change(input, { target: { value: "박" } });
    expect(container.querySelector(`[data-component="${autocomplete}_dropdown"]`)).toBeVisible();
    expect(input).toHaveAttribute("data-state", "open");
    fireEvent.click(await screen.findByText("박서연"));

    expect(screen.getAllByRole("button", { name: "박서연 수신자 제거" })).toHaveLength(1);
    expect((screen.getByLabelText("메시지 본문") as HTMLTextAreaElement).value).toContain("박서연 산모님");
    expect(container.querySelector(`[data-component="${autocomplete}_dropdown"]`)).not.toBeInTheDocument();
  });

  it("loads a frontend fallback template that requires the client name variable", async () => {
    renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "예약 완료" }));

    expect(screen.getByRole("combobox", { name: /템플릿 선택/ })).toHaveTextContent("예약 완료");
    expect(screen.getByLabelText(/산모님 성함/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "김지니" } });

    expect((screen.getByLabelText("메시지 본문") as HTMLTextAreaElement).value).toContain("김지니 산모님");
  });

  it("auto-fills price information variables from select controls", async () => {
    const { container } = renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "금액 및 계좌번호" }));

    expect(screen.getByRole("combobox", { name: "바우처 유형 *" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBeDisabled();
    expect(screen.queryByLabelText("서비스 주수")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("총 서비스 금액")).not.toBeInTheDocument();
    expect(
      Array.from(
        container.querySelectorAll(
          '[data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info"] > [data-template-variable-key]',
        ),
      ).map((element) => element.getAttribute("data-template-variable-key")),
    ).toEqual(["type", "duration", "bankAccount", "voucherYear"]);

    fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "김지니" } });

    fireEvent.keyDown(screen.getByRole("combobox", { name: "바우처 유형 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "A통합-2형" }));

    expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toBeEnabled();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "서비스 기간 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "10일" }));

    fireEvent.keyDown(screen.getByRole("combobox", { name: "지역 *" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /서구/ }));

    expect(screen.getByText("2,196,000")).toBeInTheDocument();
    expect(screen.getByText("462,000")).toBeInTheDocument();
    expect(screen.getByText("농협은행 351-1268-7728-43")).toBeInTheDocument();
    const bodyValue = (screen.getByLabelText("메시지 본문") as HTMLTextAreaElement).value;
    expect(bodyValue).toContain("출퇴근 2주");
    expect(bodyValue).toContain("평일기준 10일");
    expect(bodyValue).toContain("2,196,000원");
    expect(bodyValue).toContain("농협은행 351-1268-7728-43");
  });

  it("prefills price information variables and account from a selected client recipient", async () => {
    renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "금액 및 계좌번호" }));
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "바우처 유형 *" })).toBeInTheDocument();
    });

    const recipientNameInput = screen.getByLabelText(/산모님 성함/);
    const receiverInput = screen.getByLabelText(/휴대 전화번호/);

    expect(recipientNameInput).toHaveAttribute(
      "data-component",
      "mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-row_autocomplete_input",
    );
    expect(receiverInput).toHaveAttribute("data-component", `${FORM_CARD_CONTENT}_recipient_row_input`);

    fireEvent.focus(recipientNameInput);
    fireEvent.change(recipientNameInput, { target: { value: "박서연" } });
    fireEvent.click(await screen.findByText("박서연"));
    fireEvent.blur(recipientNameInput);

    expect(recipientNameInput).toHaveValue("");
    expect(screen.queryByRole("button", { name: "선택 해제" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "박서연 수신자 제거" })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "바우처 유형 *" })).toHaveTextContent("A통합-2형");
      expect((screen.getByLabelText("메시지 본문") as HTMLTextAreaElement).value).toContain("2,196,000원");
    });

    expect(screen.getByRole("combobox", { name: "지역 *" })).toHaveTextContent("서구");

    const bodyValue = (screen.getByLabelText("메시지 본문") as HTMLTextAreaElement).value;
    expect(bodyValue).toContain("박서연 산모님");
    expect(bodyValue).toContain("출퇴근 2주");
    expect(bodyValue).toContain("평일기준 10일");
    expect(bodyValue).toContain("A통합2형");
    expect(bodyValue).toContain("2,196,000원");
    expect(bodyValue).toContain("462,000원");
    expect(bodyValue).toContain("농협은행 351-1268-7728-43");

    fireEvent.click(screen.getByRole("button", { name: "박서연 수신자 제거" }));

    await waitFor(() => {
      expect(recipientNameInput).toHaveValue("");
      expect(screen.queryByRole("button", { name: "박서연 수신자 제거" })).not.toBeInTheDocument();
    });
  });

  it("prefills service information variables from a selected client recipient", async () => {
    renderPage();

    await openTemplateSelect();
    fireEvent.click(screen.getByRole("option", { name: "서비스 안내" }));

    const recipientNameInput = screen.getByLabelText(/산모님 성함/);
    fireEvent.focus(recipientNameInput);
    fireEvent.change(recipientNameInput, { target: { value: "박서연" } });
    fireEvent.click(await screen.findByText("박서연"));

    expect(recipientNameInput).toHaveValue("");
    expect(screen.getByRole("button", { name: "박서연 수신자 제거" })).toBeInTheDocument();
    expect(screen.getByLabelText(/서비스 시작일/)).toHaveValue("2026. 06. 10.");
    expect(screen.getByLabelText("메시지 본문")).toHaveValue(
      "박서연 산모님~♡\n서비스 시작일: 2026. 06. 10.\n산후관리서비스 관련 안내사항을 보내드립니다 :)",
    );
  });

  it("sends long template messages as auto type with an LMS title", async () => {
    mockUseSystemTemplate.mockImplementation((key: string) => {
      if (key === "SERVICE_INFO") {
        return { data: null };
      }

      if (key === "GREETING") {
        return {
          data: {
            id: "system-greeting",
            templateKey: "GREETING",
            name: "인사 메시지",
            description: "고객 인사 메시지",
            content: "안녕하세요, 인천 아이미래로 입니다. 산모님과 아기의 건강한 회복을 위해 서비스 안내를 드립니다.",
            requiredVariables: [],
            customVariables: [],
            updatedAt: "2026-06-04T00:00:00.000Z",
          },
        };
      }

      return { data: null };
    });

    renderPage();
    await addManualRecipient("010-1234-5678");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({
          msgType: "AUTO",
          title: "인사 메시지",
        }),
      );
    });
  });

  describe("receiver field messages", () => {
    const selectPriceInfoTemplate = async () => {
      renderPage();
      await openTemplateSelect();
      fireEvent.click(screen.getByRole("option", { name: "금액 및 계좌번호" }));
      await waitFor(() => {
        expect(screen.getByLabelText(/산모님 성함/)).toBeInTheDocument();
      });
      // The client-name template swaps the search box for a plain phone input.
      return screen.getByLabelText(/휴대 전화번호/);
    };

    it("shows nothing in the slot on first render and uses the example placeholder", () => {
      renderPage();

      expect(receiverSlot()).toBeEmptyDOMElement();
      expect(receiverSlot()).toHaveAttribute("aria-live", "polite");
      expect(screen.getByLabelText(/휴대 전화번호/)).not.toHaveAttribute("aria-invalid", "true");
      expect(screen.queryByText(/YYYY-MM-DD|YYMMDD/)).not.toBeInTheDocument();
    });

    it("points the plain phone input at its slot for assistive technology", async () => {
      const receiverInput = await selectPriceInfoTemplate();

      expect(receiverInput).toHaveAttribute("aria-describedby", "receiver-message");
      expect(receiverInput).toHaveAttribute("placeholder", "010-1234-5678");
      expect(receiverSlot()).toBeEmptyDOMElement();
    });

    it("hints while a number is typed, then reports the format error after leaving it", async () => {
      const receiverInput = await selectPriceInfoTemplate();

      fireEvent.focus(receiverInput);
      fireEvent.change(receiverInput, { target: { value: "0101234" } });
      expect(receiverInput).toHaveValue("010-1234");
      expect(receiverSlot()).toHaveTextContent("010-1234-5678 형식");
      expect(receiverSlot()).not.toHaveTextContent("입력해 주세요");
      expect(receiverInput).not.toHaveAttribute("aria-invalid", "true");

      fireEvent.blur(receiverInput);
      expect(receiverSlot()).toHaveTextContent("010-1234-5678로 입력해 주세요");
      expect(receiverInput).toHaveAttribute("aria-invalid", "true");
    });

    it("auto-hyphenates a typed number and clears the message once it is complete", async () => {
      const receiverInput = await selectPriceInfoTemplate();

      fireEvent.focus(receiverInput);
      fireEvent.change(receiverInput, { target: { value: "01012345678" } });
      expect(receiverInput).toHaveValue("010-1234-5678");
      expect(receiverSlot()).toBeEmptyDOMElement();
    });

    it("asks for the number in the slot when Enter is pressed on an empty input", async () => {
      const receiverInput = await selectPriceInfoTemplate();

      fireEvent.keyDown(receiverInput, { key: "Enter" });

      expect(receiverSlot()).toHaveTextContent("휴대 전화번호를 입력해 주세요");
      fireEvent.change(receiverInput, { target: { value: "010" } });
      expect(receiverSlot()).not.toHaveTextContent("휴대 전화번호를 입력해 주세요");
    });

    it("reports a duplicate recipient in the slot instead of the top alert", async () => {
      renderPage();
      await addManualRecipient("010-1234-5678");

      const receiverInput = screen.getByLabelText(/휴대 전화번호/);
      fireEvent.focus(receiverInput);
      fireEvent.change(receiverInput, { target: { value: "010-1234-5678" } });
      fireEvent.keyDown(receiverInput, { key: "Enter" });

      // The search box adds a typed number after a short delay.
      await waitFor(() => {
        expect(receiverSlot()).toHaveTextContent("이미 추가된 수신자예요");
      });
      expect(screen.queryByText("이미 추가된 수신자입니다.")).not.toBeInTheDocument();
    });

    describe("recipient picked from the client dropdown", () => {
      const secondClient: Client = { ...mockClients[0]!, id: 8, name: "김하나", phone: "01011112222" };
      const topAlerts = () => document.querySelectorAll('[data-component$="card_body_error"], [role="alert"]');

      async function pickFromDropdown(name: string) {
        const nameInput = screen.getByLabelText(/산모님 성함/);
        fireEvent.focus(nameInput);
        fireEvent.change(nameInput, { target: { value: name } });
        // The chip row repeats the name of an already-added client; the dropdown row is the other match.
        const row = await waitFor(() => {
          const match = screen
            .getAllByText(name)
            .find((element) => !element.closest('[data-component$="recipient_row_chips"]'));
          expect(match).toBeDefined();
          return match!;
        });
        fireEvent.click(row);
      }

      async function renderWithTemplate() {
        mockUseAllClients.mockReturnValue({ data: [mockClients[0], secondClient], isLoading: false });
        renderPage();
        await openTemplateSelect();
        fireEvent.click(screen.getByRole("option", { name: "서비스 안내" }));
      }

      it("reports an already-added client in the receiver slot only, then clears on the next valid pick", async () => {
        await renderWithTemplate();
        await pickFromDropdown("박서연");
        expect(await screen.findByRole("button", { name: "박서연 수신자 제거" })).toBeInTheDocument();
        expect(receiverSlot()).toBeEmptyDOMElement();

        await pickFromDropdown("박서연");

        await waitFor(() => {
          expect(receiverSlot()).toHaveTextContent("이미 추가된 수신자예요");
        });
        expect(screen.getAllByRole("button", { name: "박서연 수신자 제거" })).toHaveLength(1);
        expect(screen.queryByText(/이미 추가된 수신자(입니다|예요)/, { selector: "[role='alert'] *, [role='alert']" })).not.toBeInTheDocument();
        expect(topAlerts()).toHaveLength(0);

        await pickFromDropdown("김하나");

        expect(await screen.findByRole("button", { name: "김하나 수신자 제거" })).toBeInTheDocument();
        expect(receiverSlot()).not.toHaveTextContent("이미 추가된 수신자예요");
      });

      it("clears the duplicate message when the duplicate recipient is removed", async () => {
        await renderWithTemplate();
        await pickFromDropdown("박서연");
        await pickFromDropdown("박서연");
        await waitFor(() => expect(receiverSlot()).toHaveTextContent("이미 추가된 수신자예요"));

        fireEvent.click(screen.getByRole("button", { name: "박서연 수신자 제거" }));

        expect(receiverSlot()).not.toHaveTextContent("이미 추가된 수신자예요");
      });

      it("clears the duplicate message when the client search text changes", async () => {
        await renderWithTemplate();
        await pickFromDropdown("박서연");
        await pickFromDropdown("박서연");
        await waitFor(() => expect(receiverSlot()).toHaveTextContent("이미 추가된 수신자예요"));

        fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "김" } });

        expect(receiverSlot()).not.toHaveTextContent("이미 추가된 수신자예요");
      });

      it("reports the recipient limit in the slot only when a client is picked at 50 recipients", async () => {
        await renderWithTemplate();
        await addManualRecipient(
          Array.from({ length: 50 }, (_, index) => `010-0000-${String(index + 1).padStart(4, "0")}`).join(","),
        );

        await pickFromDropdown("박서연");

        await waitFor(() => expect(receiverSlot()).toHaveTextContent("수신자는 최대 50명까지예요"));
        expect(screen.queryByRole("button", { name: "박서연 수신자 제거" })).not.toBeInTheDocument();
        expect(topAlerts()).toHaveLength(0);
      });

      it("reports a client without a phone number in the slot only", async () => {
        mockUseAllClients.mockReturnValue({ data: [{ ...secondClient, phone: "" }], isLoading: false });
        renderPage();
        await openTemplateSelect();
        fireEvent.click(screen.getByRole("option", { name: "서비스 안내" }));

        await pickFromDropdown("김하나");

        await waitFor(() => expect(receiverSlot()).toHaveTextContent("연락처가 없는 고객이에요"));
        expect(topAlerts()).toHaveLength(0);
      });
    });
  });

  describe("body and variable slots", () => {
    const bodySlot = () => document.getElementById("body-message") as HTMLElement;

    it("keeps the unreplaced-variable hint in the body slot and clears it once none is left", async () => {
      renderPage();
      fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "#{name} 산모님 안내" } });

      expect(bodySlot()).toHaveTextContent("템플릿 변수가 남아 있어요");
      expect(bodySlot()).toHaveAttribute("aria-live", "polite");
      expect(screen.getByLabelText("메시지 본문")).toHaveAttribute("aria-describedby", "body-message");
      // The hint is a slot message only: no sr-only paragraph or top alert repeats it.
      expect(screen.getAllByText("템플릿 변수가 남아 있어요")).toHaveLength(1);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "변수 없는 본문" } });
      expect(bodySlot()).toBeEmptyDOMElement();
    });

    it("puts a failed send's problems in the field slots instead of a top alert", async () => {
      renderPage();
      await addManualRecipient("010-1234-5678");
      fireEvent.change(screen.getByLabelText("메시지 본문"), { target: { value: "" } });
      expect(bodySlot()).toBeEmptyDOMElement();

      // The send button is disabled while a problem exists, so the form is submitted directly (Enter key).
      const form = screen.getByLabelText("메시지 본문").closest("form") as HTMLFormElement;
      fireEvent.submit(form);

      expect(bodySlot()).toHaveTextContent("본문을 입력해 주세요");
      expect(screen.queryByText("메시지 본문을 입력해 주세요.")).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(mockApiPost).not.toHaveBeenCalled();
    });
  });

  describe("values of an earlier client", () => {
    const clientA: Client = {
      ...mockClients[0]!,
      id: 7,
      name: "박서연",
      phone: "01077778888",
      address: "인천 연수구 송도대로 1",
      birthday: "950101",
      dueDate: "2026-05-01",
      startDate: "2026-06-10",
      endDate: "2026-06-24",
      primaryEmployee: { id: 1, name: "김도우" } as Client["primaryEmployee"],
    };
    // Picked after A: a phone number and a name, and nothing else on the record.
    const clientB: Client = {
      ...clientA,
      id: 8,
      name: "이수빈",
      phone: "01099998888",
      address: null,
      birthday: null,
      dueDate: null,
      startDate: null,
      endDate: null,
      type: null,
      duration: null,
      fullPrice: null,
      grant: null,
      actualPrice: null,
      areaId: null,
      primaryEmployee: null,
    };
    const clientC: Client = { ...clientB, id: 9, name: "최다온", phone: "01033334444", address: "부천시 중동" };

    const A_VALUES = [
      "박서연", "010-7777-8888", "송도대로", "950101", "2026. 05. 01.", "2026. 06. 10.", "2026. 06. 24.",
      "2,196,000", "1,734,000", "462,000", "김도우", "A통합", "농협은행", "351-1268-7728-43", "receipt-7",
    ];
    const SHEET = [
      "name", "phone", "address", "birthday", "dueDate", "startDate", "endDate", "type", "duration",
      "fullPrice", "grant", "actualPrice", "primaryEmployee", "memo",
    ];
    const SHEET_CONTENT = SHEET.map((key) => `${key}={{${key}}}`).join("\n");
    const sheetText = (values: Record<string, string>) =>
      SHEET.map((key) => `${key}=${values[key] ?? `{{${key}}}`}`).join("\n");
    const A_SHEET = {
      name: "박서연",
      phone: "010-7777-8888",
      address: "인천 연수구 송도대로 1",
      birthday: "950101",
      dueDate: "2026. 05. 01.",
      startDate: "2026. 06. 10.",
      endDate: "2026. 06. 24.",
      type: "A통합-2형",
      duration: "10",
      fullPrice: "2,196,000",
      grant: "1,734,000",
      actualPrice: "462,000",
      primaryEmployee: "김도우",
    };
    const B_SHEET = { name: "이수빈", phone: "010-9999-8888" };

    // A template whose variables may all stay empty except the name, so a text with gaps can be sent.
    function mockSheetTemplate() {
      const base = mockUseSystemTemplate.getMockImplementation()!;
      mockUseSystemTemplate.mockImplementation((key: string) => key === "SERVICE_INFO"
        ? {
          data: {
            id: "system-service-info", templateKey: "SERVICE_INFO", name: "서비스 안내", description: "",
            content: SHEET_CONTENT,
            requiredVariables: SHEET.map((variable) => ({
              key: variable, label: `변수 ${variable}`, type: "string", required: variable === "name",
            })),
            customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
          },
        }
        : base(key));
    }

    beforeEach(() => {
      mockUseAllClients.mockReturnValue({ data: [clientA, clientB, clientC], isLoading: false });
    });

    const body = () => screen.getByLabelText("메시지 본문") as HTMLTextAreaElement;
    const chip = (name: string) => screen.queryByRole("button", { name: `${name} 수신자 제거` });
    const removeChip = (name: string) => fireEvent.click(chip(name)!);
    const field = (key: string) => document.querySelector<HTMLInputElement>(
      `input[data-template-variable-key="${key}"]`,
    )!;

    async function selectTemplate(name: string) {
      const trigger = screen.getByRole("combobox", { name: /템플릿 선택/ });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name }));
    }

    async function pick(name: string) {
      const nameInput = screen.getByLabelText(/산모님 성함/);
      fireEvent.focus(nameInput);
      fireEvent.change(nameInput, { target: { value: name } });
      const row = await waitFor(() => {
        const match = screen
          .getAllByText(name)
          .find((element) => !element.closest('[data-component$="recipient_row_chips"]'));
        expect(match).toBeDefined();
        return match!;
      });
      fireEvent.click(row);
      fireEvent.blur(nameInput);
    }

    const sentRequests = () => mockApiPost.mock.calls
      .filter(([url]) => url === "/message-deliveries/sms")
      .map(([, payload]) => payload as Record<string, unknown>);

    async function send(count: number) {
      mockApiPost.mockImplementation((_url: string, payload: { receiver: string; idempotencyKey: string }) =>
        Promise.resolve(validSmsResponse(payload.receiver)));
      fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
      await waitFor(() => expect(sentRequests()).toHaveLength(count));
      await act(async () => {});
      return sentRequests();
    }

    function expectNothingOfA(text: string) {
      for (const value of A_VALUES) expect(text).not.toContain(value);
    }

    async function openSheetWithA() {
      mockSheetTemplate();
      renderPage();
      await selectTemplate("서비스 안내");
      fireEvent.change(field("memo"), { target: { value: "직접 입력한 메모" } });
      await pick("박서연");
      await waitFor(() => expect(body().value).toBe(sheetText({ ...A_SHEET, memo: "직접 입력한 메모" })));
    }

    it("leaves a removed client's values out of the next client's text and payload", async () => {
      await openSheetWithA();
      removeChip("박서연");
      expectNothingOfA(body().value);

      await pick("이수빈");

      expect(body().value).toBe(sheetText(B_SHEET));
      const [request] = await send(1);
      expect(request).toMatchObject({ receiver: "010-9999-8888", clientId: 8, recipientName: "이수빈" });
      expectNothingOfA(JSON.stringify(request));
      expect(request!.message).toBe(sheetText(B_SHEET));
    });

    it("empties what the next picked client does not have while the earlier chip stays", async () => {
      await openSheetWithA();

      await pick("이수빈");

      // Her chip starts from her own record: what was typed for the first client stays on that chip.
      expect(body().value).toBe(sheetText(B_SHEET));
      expectNothingOfA(body().value);
      expect(field("address").value).toBe("");
    });

    it("leaves a removed client's values out of a text for a typed number", async () => {
      await openSheetWithA();
      removeChip("박서연");
      await addManualRecipient("010-1234-5678");

      expect(body().value).toBe(sheetText({}));
      expect(screen.getByRole("button", { name: "즉시 발송" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
      // The name is still required, so nothing goes out.
      await act(async () => {});
      expect(sentRequests()).toHaveLength(0);
    });

    it("keeps the picked client's values when another chip is removed", async () => {
      await openSheetWithA();
      await addManualRecipient("010-1234-5678");
      removeChip("010-1234-5678");
      expect(body().value).toBe(sheetText({ ...A_SHEET, memo: "직접 입력한 메모" }));

      await pick("최다온");
      const cSheet = { name: "최다온", phone: "010-3333-4444", address: "부천시 중동" };
      expect(body().value).toBe(sheetText(cSheet));

      removeChip("박서연");
      expect(body().value).toBe(sheetText(cSheet));
    });

    it("drops what staff typed on a typed number's chip when it is removed", async () => {
      mockSheetTemplate();
      renderPage();
      await selectTemplate("서비스 안내");
      await addManualRecipient("010-1234-5678");
      fireEvent.change(field("address"), { target: { value: "직접 입력한 주소" } });
      removeChip("010-1234-5678");

      expect(field("address").value).toBe("");
    });

    it("drops a hand edit of the removed client's text", async () => {
      await openSheetWithA();
      fireEvent.change(body(), { target: { value: `${body().value}\n덧붙인 말` } });

      removeChip("박서연");

      expect(body().value).toBe(sheetText({}));
    });

    it("keeps a free-form text staff wrote when a client chip is removed", async () => {
      await openSheetWithA();
      await selectTemplate("직접 작성");
      fireEvent.change(body(), { target: { value: "직접 쓴 안내" } });

      removeChip("박서연");

      expect(body().value).toBe("직접 쓴 안내");
    });

    it("leaves nothing of the earlier client for a template chosen afterwards", async () => {
      renderPage();
      await selectTemplate("금액 및 계좌번호");
      await pick("박서연");
      await waitFor(() => expect(body().value).toContain("2,196,000원"));
      await selectTemplate("서비스 안내");

      await pick("이수빈");
      await selectTemplate("금액 및 계좌번호");

      expect(body().value).toContain("이수빈");
      expectNothingOfA(body().value);
      expect(screen.getByRole("combobox", { name: "지역 *" })).not.toHaveTextContent("서구");
    });

    it.each(["removed first", "kept as a chip"])(
      "empties type, duration, amounts and area on the price template when the earlier client is %s",
      async (mode) => {
        renderPage();
        await selectTemplate("금액 및 계좌번호");
        fireEvent.keyDown(screen.getByRole("combobox", { name: "바우처 연도 *" }), { key: "ArrowDown" });
        const year = String(new Date().getFullYear() + 1);
        fireEvent.click(await screen.findByRole("option", { name: `${year}년` }));
        await pick("박서연");
        await waitFor(() => expect(body().value).toContain("2,196,000원"));
        expect(screen.getByRole("combobox", { name: "지역 *" })).toHaveTextContent("서구");

        if (mode === "removed first") {
          removeChip("박서연");
          expect(screen.getByRole("combobox", { name: "지역 *" })).not.toHaveTextContent("서구");
          expectNothingOfA(body().value);
        }
        await pick("이수빈");

        expect(body().value).toContain("이수빈");
        expectNothingOfA(body().value);
        expect(screen.getByRole("combobox", { name: "바우처 유형 *" })).not.toHaveTextContent("A통합");
        expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).not.toHaveTextContent("10일");
        expect(screen.getByRole("combobox", { name: "지역 *" })).not.toHaveTextContent("서구");
        expect(screen.queryByText("2,196,000")).not.toBeInTheDocument();
        // The next client has no service dates, so her pick gives this year, not the earlier choice.
        expect(screen.getByRole("combobox", { name: "바우처 연도 *" }))
          .toHaveTextContent(`${new Date().getFullYear()}년`);
      },
    );

    it("empties the chosen area once the price message has been sent", async () => {
      const base = mockUseSystemTemplate.getMockImplementation()!;
      mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
        ? {
          data: {
            id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
            content: "{{name}} {{fullPrice}}원 {{bankName}} {{accNum}}",
            requiredVariables: [], customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
          },
        }
        : base(key));
      renderPage();
      await selectTemplate("금액 및 계좌번호");
      await pick("박서연");
      await waitFor(() => expect(body().value).toContain("2,196,000원"));

      await send(1);

      await waitFor(() => expect(chip("박서연")).not.toBeInTheDocument());
      expect(screen.getByRole("combobox", { name: "지역 *" })).not.toHaveTextContent("서구");
    });

    const nameBox = () => screen.getByLabelText(/산모님 성함/) as HTMLInputElement;
    const typeName = (value: string) => fireEvent.change(nameBox(), { target: { value } });
    const mockBranchTemplate = (content: string) =>
      mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content }]);

    async function openNameOnlyWithA() {
      mockBranchTemplate("{{name}} 산모님 안내");
      renderPage();
      await selectTemplate("지점 안내");
      await pick("박서연");
      await waitFor(() => expect(body().value).toBe("박서연 산모님 안내"));
    }

    it("keeps the name in the box in the text when the picked client is removed", async () => {
      await openNameOnlyWithA();
      typeName("홍길순");
      await addManualRecipient("010-1234-5678");

      removeChip("박서연");

      // The number's chip took the name, which emptied the box.
      expect(nameBox()).toHaveValue("");
      expect(body().value).toBe("홍길순 산모님 안내");
      const [request] = await send(1);
      expect(request).toMatchObject({ receiver: "010-1234-5678", message: "홍길순 산모님 안내" });
    });

    it("empties the name when the picked client is removed and the box is empty", async () => {
      await openNameOnlyWithA();

      removeChip("박서연");

      expect(nameBox()).toHaveValue("");
      expect(body().value).toBe("{{name}} 산모님 안내");
    });

    it("drops a removed client's hand edit although the name in the box leaves the same values", async () => {
      await openNameOnlyWithA();
      typeName("홍길순");
      fireEvent.change(body(), { target: { value: "홍길순 산모님 안내\n덧붙인 말" } });

      removeChip("박서연");

      expect(body().value).toBe("홍길순 산모님 안내");
    });

    it("empties what was typed for a client whose chip is removed after the shown client's", async () => {
      mockSheetTemplate();
      renderPage();
      await selectTemplate("서비스 안내");
      await pick("박서연");
      await pick("이수빈");
      removeChip("이수빈");
      typeName("박서연");
      fireEvent.change(field("address"), { target: { value: "인천 연수구 송도대로 1" } });

      removeChip("박서연");
      await addManualRecipient("010-1234-5678");

      expect(field("address").value).toBe("");
      // The number's chip took the name typed before it, which emptied the box.
      expect(nameBox()).toHaveValue("");
      expect(body().value).toBe(sheetText({ name: "박서연" }));
    });

    it("gives a value typed after a send to the next chip, also for the same client", async () => {
      mockSheetTemplate();
      renderPage();
      await selectTemplate("서비스 안내");
      await pick("이수빈");
      await send(1);
      await waitFor(() => expect(chip("이수빈")).not.toBeInTheDocument());
      fireEvent.change(field("address"), { target: { value: "직접 입력한 주소" } });

      await pick("이수빈");

      expect(field("address").value).toBe("직접 입력한 주소");
    });

    describe("refused pick", () => {
      const clientD: Client = { ...clientB, id: 10, name: "정하늘", phone: "" };
      const numbers = (count: number) =>
        Array.from({ length: count }, (_, index) => `010-0000-${String(index + 1).padStart(4, "0")}`).join(",");

      beforeEach(() => {
        mockUseAllClients.mockReturnValue({ data: [clientA, clientB, clientC, clientD], isLoading: false });
      });

      function expectNameBoxAndText(name: string) {
        expect(nameBox()).toHaveValue("");
        expect(body().value).toBe(`${name || "{{name}}"} 산모님 안내`);
      }

      async function expectNothingSent() {
        fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
        await act(async () => {});
        expect(sentRequests()).toHaveLength(0);
      }

      it("keeps the shown client's name when an earlier client is picked again", async () => {
        await openNameOnlyWithA();
        await pick("이수빈");

        await pick("박서연");

        expectNameBoxAndText("이수빈");
        expect(receiverSlot()).toHaveTextContent("이미 추가된 수신자예요");
        removeChip("박서연");
        const [request] = await send(1);
        expect(request).toMatchObject({ receiver: "010-9999-8888", message: "이수빈 산모님 안내" });
      });

      it("does not leave a removed client's name behind after she was picked twice", async () => {
        await openNameOnlyWithA();
        await pick("박서연");
        expectNameBoxAndText("박서연");

        removeChip("박서연");
        await addManualRecipient("010-1234-5678");

        expectNameBoxAndText("");
        await expectNothingSent();
      });

      it("empties the name when a refused pick replaced one typed for a typed number", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await addManualRecipient("010-9999-8888");
        typeName("홍길순");

        await pick("이수빈");

        expectNameBoxAndText("");
        await expectNothingSent();
      });

      it("keeps the shown client's name when the recipient limit refuses a pick", async () => {
        await openNameOnlyWithA();
        await addManualRecipient(numbers(49));
        await waitFor(() => expect(chip("010-0000-0049")).toBeInTheDocument());
        // Added numbers are shown; her own chip brings her text back.
        fireEvent.click(screen.getByRole("button", { name: "박서연" }));

        await pick("이수빈");

        expect(receiverSlot()).toHaveTextContent("수신자는 최대 50명까지예요");
        expectNameBoxAndText("박서연");
      });

      it("keeps the shown client's name when a client without a number is refused", async () => {
        await openNameOnlyWithA();

        await pick("정하늘");

        expect(receiverSlot()).toHaveTextContent("연락처가 없는 고객이에요");
        expectNameBoxAndText("박서연");
      });

      it("keeps the name of a client without a number while there is no recipient", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");

        await pick("정하늘");

        expect(nameBox()).toHaveValue("정하늘");
        expect(body().value).toBe("정하늘 산모님 안내");
      });

      it("keeps a typed name when the number field of a template without a name refuses a pick", async () => {
        mockUseBranchTemplates.mockReturnValue([
          { id: "t1", name: "지점 안내", content: "{{name}} 산모님 안내" },
          { id: "t2", name: "지점 공지", content: "{{address}} 안내" },
        ]);
        renderPage();
        await selectTemplate("지점 안내");
        await addManualRecipient("010-9999-8888");
        typeName("홍길순");
        await selectTemplate("지점 공지");
        const numberField = screen.getByLabelText(/휴대 전화번호/);
        fireEvent.focus(numberField);
        fireEvent.change(numberField, { target: { value: "이수빈" } });
        fireEvent.click(await screen.findByText("이수빈"));
        await waitFor(() => expect(receiverSlot()).toHaveTextContent("이미 추가된 수신자예요"));

        await selectTemplate("지점 안내");

        expect(nameBox()).toHaveValue("홍길순");
        expect(body().value).toBe("홍길순 산모님 안내");
      });

      it("sends only the chip's number after the number field of a template without a name refuses a pick", async () => {
        mockBranchTemplate("{{address}} 안내");
        renderPage();
        await selectTemplate("지점 안내");
        const numberField = () => screen.getByLabelText(/휴대 전화번호/) as HTMLInputElement;
        const pickInNumberField = async (query: string) => {
          fireEvent.focus(numberField());
          fireEvent.change(numberField(), { target: { value: query } });
          const row = await waitFor(() => {
            const match = screen
              .getAllByText("박서연")
              .find((element) => !element.closest('[data-component$="recipient_row_chips"]'));
            expect(match).toBeDefined();
            return match!;
          });
          fireEvent.click(row);
          fireEvent.blur(numberField());
        };
        await pickInNumberField("박서연");

        await pickInNumberField("서연");
        const [request] = await send(1);
        expect(request).toMatchObject({ receiver: "010-7777-8888", message: "인천 연수구 송도대로 1 안내" });
        expect(sentRequests()).toHaveLength(1);
      });
    });

    describe("price year of the service start", () => {
      // Years are relative to today: the default year of the screen is the calendar year.
      const NOW = new Date().getFullYear();
      const NEXT = NOW + 1;
      const LAST = NOW - 1;
      const TABLE: Record<number, Record<string, [string, string, string]>> = {
        [LAST]: { "10": ["2100000", "1600000", "500000"], "15": ["3100000", "2600000", "500000"] },
        [NOW]: { "10": ["2196000", "1734000", "462000"], "15": ["2848000", "2114000", "734000"] },
        [NEXT]: { "10": ["2300000", "1800000", "500000"], "15": ["3000000", "2200000", "800000"] },
      };
      const AMOUNTS: Record<number, string> = {
        [LAST]: "2,100,000/1,600,000/500,000",
        [NOW]: "2,196,000/1,734,000/462,000",
        [NEXT]: "2,300,000/1,800,000/500,000",
      };
      const STORED = "2,000,000/1,500,000/500,000";
      const NONE = "{{fullPrice}}/{{grant}}/{{actualPrice}}";
      const CONTENT = "{{name}}|{{fullPrice}}/{{grant}}/{{actualPrice}}";
      let loadedYears: number[] = [];

      // Dates arrive from the client list as full timestamps.
      const priced = (over: Partial<Client>): Client => ({
        ...clientA,
        startDate: `${NEXT}-03-02T00:00:00.000Z`,
        endDate: `${NEXT}-03-13T00:00:00.000Z`,
        fullPrice: null,
        grant: null,
        actualPrice: null,
        ...over,
      });
      const noneStored = priced({ id: 21, name: "한봄", phone: "01021210000" });
      const oneStored = priced({
        id: 22, name: "정여름", phone: "01022220000", fullPrice: "9,999,000",
        startDate: `${NOW}-03-02T00:00:00.000Z`, endDate: `${NOW}-03-13T00:00:00.000Z`,
      });
      const allStored = priced({
        id: 23, name: "윤가을", phone: "01023230000",
        fullPrice: "2,000,000", grant: "1,500,000", actualPrice: "500,000",
      });
      const noRow = priced({ id: 24, name: "서겨울", phone: "01024240000", duration: 20, grant: "1,000" });
      const endOnly = priced({ id: 25, name: "문하늘", phone: "01025250000", startDate: null });
      const overNewYear = priced({
        id: 26, name: "강나루", phone: "01026260000",
        startDate: `${NOW}-12-28T00:00:00.000Z`, endDate: `${NEXT}-01-08T00:00:00.000Z`,
      });

      beforeEach(() => {
        loadedYears = [LAST, NOW, NEXT];
        mockUseAllClients.mockReturnValue({
          data: [noneStored, oneStored, allStored, noRow, endOnly, overNewYear],
          isLoading: false,
        });
        mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => ({
          data: type && loadedYears.includes(year)
            ? Object.entries(TABLE[year] ?? {}).map(([duration, [fullPrice, grant, actualPrice]]) => (
              { id: Number(duration), type, duration, fullPrice, grant, actualPrice, year }
            ))
            : [],
          isLoading: false,
        }));
        const base = mockUseSystemTemplate.getMockImplementation()!;
        mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
          ? {
            data: {
              id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
              content: CONTENT,
              requiredVariables: ["name", "type", "duration", "fullPrice", "grant", "actualPrice"].map((variable) => (
                { key: variable, label: variable, type: "string", required: true }
              )),
              customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
            },
          }
          : base(key));
      });

      const yearSelect = () => screen.getByRole("combobox", { name: "바우처 연도 *" });
      const expectYear = (year: number) => expect(yearSelect()).toHaveTextContent(`${year}년`);
      const choose = async (label: RegExp | string, option: string) => {
        fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "ArrowDown" });
        fireEvent.click(await screen.findByRole("option", { name: option }));
      };
      const chooseYear = (year: number) => choose("바우처 연도 *", `${year}년`);
      const chooseVoucher = async () => {
        await choose("바우처 유형 *", "A통합-2형");
        await choose("서비스 기간 *", "10일");
      };

      let view: ReturnType<typeof renderPage>;
      async function openPrice() {
        view = renderPage();
        await selectTemplate("금액 및 계좌번호");
      }
      const answerArrives = () => view.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <NewMessagePage />
        </QueryClientProvider>,
      );

      async function expectSent(name: string, amounts: string) {
        expect(body().value).toBe(`${name}|${amounts}`);
        const [request] = await send(1);
        expect(request!.message).toBe(`${name}|${amounts}`);
      }

      async function expectRefused(text: string) {
        expect(body().value).toBe(text);
        fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
        await act(async () => {});
        expect(sentRequests()).toHaveLength(0);
      }

      it.each([
        ["no stored amount", noneStored, NEXT, AMOUNTS[NEXT]!],
        ["one stored amount", oneStored, NOW, AMOUNTS[NOW]!],
        ["all stored amounts", allStored, NEXT, STORED],
        ["an end date only", endOnly, NEXT, AMOUNTS[NEXT]!],
        ["a service that ends in the following year", overNewYear, NOW, AMOUNTS[NOW]!],
      ] as const)("prices a client with %s for the year of her service", async (_label, client, year, amounts) => {
        await openPrice();

        await pick(client.name);

        expectYear(year);
        await expectSent(client.name, amounts);
      });

      it("fills all three amounts when the price table arrives after the pick", async () => {
        loadedYears = [];
        await openPrice();
        await pick("정여름");
        expect(body().value).toBe(`정여름|${NONE}`);

        loadedYears = [NOW];
        answerArrives();

        await expectSent("정여름", AMOUNTS[NOW]!);
      });

      it("sends nothing when the table has no row for a client with a missing amount", async () => {
        await openPrice();

        await pick("서겨울");

        await expectRefused(`서겨울|${NONE}`);
      });

      it("corrects the year and the amounts when the years arrive after the pick", async () => {
        await openPrice();
        await pick("한봄");
        expect(body().value).toBe(`한봄|${AMOUNTS[NEXT]}`);

        mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
        answerArrives();

        expectYear(NOW);
        await expectSent("한봄", AMOUNTS[NOW]!);
      });

      it("keeps a year staff chose after the pick when the years arrive", async () => {
        await openPrice();
        await pick("한봄");
        await chooseYear(NOW);
        await chooseYear(LAST);
        await choose("서비스 기간 *", "10일");

        mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW, NEXT] });
        answerArrives();

        expectYear(LAST);
        await expectSent("한봄", AMOUNTS[LAST]!);
      });

      it("replaces a year staff chose before the pick", async () => {
        await openPrice();
        await chooseYear(LAST);

        await pick("한봄");

        expectYear(NEXT);
        await expectSent("한봄", AMOUNTS[NEXT]!);
      });

      it("returns her year to this year when she is removed", async () => {
        await openPrice();
        await pick("한봄");

        removeChip("한봄");

        expectYear(NOW);
        await addManualRecipient("010-1234-5678");
        fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "홍길순" } });
        await chooseVoucher();
        await expectSent("홍길순", AMOUNTS[NOW]!);
      });

      it("drops a year staff chose for the shown client with her chip", async () => {
        await openPrice();
        await pick("한봄");
        await pick("윤가을");
        removeChip("윤가을");
        await chooseYear(NOW);
        await chooseYear(LAST);

        removeChip("한봄");

        expectYear(NOW);
      });

      it("returns her year to this year after the message is sent", async () => {
        await openPrice();
        await pick("한봄");

        await send(1);

        await waitFor(() => expect(chip("한봄")).not.toBeInTheDocument());
        expectYear(NOW);
      });

      it.each(["on opening", "once the list arrives"])("takes the year of the client in the link %s", async (mode) => {
        mockSearchParams = new URLSearchParams({ clientId: "21", template: "PRICE_INFO" });
        if (mode === "once the list arrives") {
          mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
        }
        view = renderPage();
        if (mode === "once the list arrives") {
          mockUseAllClients.mockReturnValue({ data: [noneStored], isLoading: false });
          answerArrives();
        }
        await waitFor(() => expectYear(NEXT));
        await chooseVoucher();
        await expectSent("한봄", AMOUNTS[NEXT]!);
      });

      it("moves amounts chosen for the link client to the year that arrives", async () => {
        mockSearchParams = new URLSearchParams({ clientId: "21", template: "PRICE_INFO" });
        view = renderPage();
        await waitFor(() => expectYear(NEXT));
        await chooseVoucher();
        expect(body().value).toBe(`한봄|${AMOUNTS[NEXT]}`);

        mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
        answerArrives();

        expectYear(NOW);
        await expectSent("한봄", AMOUNTS[NOW]!);
      });

      it("drops a hand edit made while the price table was on its way", async () => {
        loadedYears = [];
        await openPrice();
        await pick("한봄");
        fireEvent.change(body(), { target: { value: `한봄|${NONE} 직접 덧붙임` } });

        loadedYears = [NEXT];
        answerArrives();

        await expectSent("한봄", AMOUNTS[NEXT]!);
      });

      it("prices from the table a client who was picked on another template", async () => {
        mockBranchTemplate("{{name}} {{type}} {{duration}} {{fullPrice}}");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("정여름");
        await pick("한봄");

        await selectTemplate("금액 및 계좌번호");

        expectYear(NEXT);
        await waitFor(() => expect(body().value).toBe(`한봄|${AMOUNTS[NEXT]}`));
      });

      it("keeps the picked client's year when the link client turns up later", async () => {
        mockSearchParams = new URLSearchParams({ clientId: "21", template: "PRICE_INFO" });
        mockUseAllClients.mockReturnValue({ data: [oneStored], isLoading: false });
        view = renderPage();
        await pick("정여름");
        expectYear(NOW);

        mockUseAllClients.mockReturnValue({ data: [oneStored, noneStored], isLoading: false });
        answerArrives();
        await waitFor(() => expect(chip("한봄")).toBeInTheDocument());

        expectYear(NOW);
      });

      it("takes the link client's year over one chosen before the client list arrived", async () => {
        mockSearchParams = new URLSearchParams({ clientId: "21", template: "PRICE_INFO" });
        mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
        view = renderPage();
        await chooseYear(LAST);

        mockUseAllClients.mockReturnValue({ data: [noneStored], isLoading: false });
        answerArrives();

        await waitFor(() => expectYear(NEXT));
      });

      it("keeps the next client's stored amounts after a client priced from the table", async () => {
        await openPrice();
        await pick("한봄");

        await pick("윤가을");

        expect(body().value).toBe(`윤가을|${STORED}`);
      });

      it.each(["removed", "sent to"])(
        "keeps amounts staff typed after a table-priced client was %s",
        async (mode) => {
          mockBranchTemplate("{{name}}|{{fullPrice}}/{{grant}}/{{actualPrice}}");
          await openPrice();
          await pick("한봄");
          if (mode === "removed") {
            removeChip("한봄");
          } else {
            await send(1);
            await waitFor(() => expect(chip("한봄")).not.toBeInTheDocument());
          }
          await selectTemplate("지점 안내");
          fireEvent.change(field("fullPrice"), { target: { value: "1" } });

          await selectTemplate("금액 및 계좌번호");
          await selectTemplate("지점 안내");

          expect(field("fullPrice").value).toBe("1");
        },
      );

      it("leaves a stored amount on a template that is not the price message", async () => {
        mockBranchTemplate("{{name}} {{fullPrice}}");
        renderPage();
        await selectTemplate("지점 안내");

        await pick("정여름");

        expect(body().value).toBe("정여름 9,999,000");
      });

      describe("amounts follow the period and type in effect", () => {
        const T10 = "2,300,000/1,800,000/500,000";
        const T15 = "3,000,000/2,200,000/800,000";
        const ALL = "{{fullPrice}}/{{grant}}/{{actualPrice}}";
        // Stored amounts that no table row holds, so a stale copy cannot pass for a table price.
        const stored10 = priced({
          id: 31, name: "오하늘", phone: "01031310000", duration: 10,
          fullPrice: "2,000,000", grant: "1,500,000", actualPrice: "500,000",
        });
        const open15 = priced({ id: 32, name: "조아라", phone: "01032320000", duration: 15 });
        const second10 = priced({
          id: 33, name: "배보라", phone: "01033330000", duration: 10,
          fullPrice: "2,000,000", grant: "1,500,000", actualPrice: "500,000",
        });

        beforeEach(() => {
          mockUseAllClients.mockReturnValue({ data: [stored10, open15, second10], isLoading: false });
          const base = mockUseSystemTemplate.getMockImplementation()!;
          mockUseSystemTemplate.mockImplementation((key: string) => {
            const template = base(key);
            return key === "PRICE_INFO"
              ? {
                data: {
                  ...template.data,
                  content: `{{name}}|{{weeks}}주|{{duration}}|${ALL}`,
                  requiredVariables: ["name", "type", "duration", "weeks", "fullPrice", "grant", "actualPrice"]
                    .map((variable) => ({ key: variable, label: variable, type: "string", required: true })),
                },
              }
              : template;
          });
        });

        const typeInto = (key: string, value: string) => fireEvent.change(field(key), { target: { value } });

        it("prices a 10-day client from her stored amounts on the price message", async () => {
          await openPrice();

          await pick("오하늘");

          await expectSent("오하늘", "2주|10|2,000,000/1,500,000/500,000");
        });

        it.each([
          ["the period", "duration", "15"],
          ["the weeks", "weeks", "3"],
        ] as const)("prices the new period from the table when %s was edited on a template and she comes back", async (_label, key, value) => {
          mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|{{weeks}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          expect(field("fullPrice").value).toBe("2,000,000");

          typeInto(key, value);
          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
          const [request] = await send(1);
          expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          expect(JSON.stringify(request)).not.toContain("2,000,000/1,500,000");
        });

        it("derives the weeks from the period when the template has no weeks field", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          typeInto("duration", "15");
          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
        });

        it.each([
          ["the period", "duration", "15"],
          ["the weeks", "weeks", "3"],
        ] as const)("keeps %s typed in a focused box when the link client's list arrives, and prices by it once the box is left", async (_label, key, typed) => {
          const user = typist();
          mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|{{weeks}}|${ALL}`);
          mockSearchParams = new URLSearchParams({ clientId: "31" });
          mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
          view = renderPage();
          await selectTemplate("지점 안내");
          await user.type(field(key), typed);
          expect(field(key)).toHaveFocus();

          mockUseAllClients.mockReturnValue({ data: [stored10, open15, second10], isLoading: false });
          answerArrives();
          await waitFor(() => expect(chip("오하늘")).toBeInTheDocument());

          // The box still holds what was typed, and the 10-day record has not replaced it.
          expect(field(key)).toHaveValue(typed);
          expect(field(key)).toHaveFocus();
          await user.tab();
          expect(field("duration")).toHaveValue("15");
          expect(field("fullPrice")).toHaveValue("");

          await selectTemplate("금액 및 계좌번호");
          await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
          const [request] = await send(1);
          expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          expect(JSON.stringify(request)).not.toContain("2,000,000/1,500,000");
        });

        it("derives the period from the weeks when the template has no period field", async () => {
          mockBranchTemplate(`{{name}}|{{weeks}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          typeInto("weeks", "3");
          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
          expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toHaveTextContent("15일");
        });

        it("sends nothing for the new period while its table row is pending", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          loadedYears = [];
          answerArrives();

          typeInto("duration", "15");
          await selectTemplate("금액 및 계좌번호");

          await expectRefused(`오하늘|3주|15|${NONE}`);
          expect(body().value).not.toContain("2,000,000");
        });

        it("prices another voucher type from the table instead of the stored amounts", async () => {
          mockBranchTemplate(`{{name}}|{{type}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          typeInto("type", "A가-2형");
          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
          expect(screen.getByRole("combobox", { name: "바우처 유형 *" })).toHaveTextContent("A가-2형");
        });

        it("sends nothing for a period the table has no row for", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          typeInto("duration", "20");
          typeInto("fullPrice", "");
          await selectTemplate("금액 및 계좌번호");

          await expectRefused(`오하늘|4주|20|${NONE}`);
        });

        it("keeps stored amounts whose period was not changed through a round trip", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          await selectTemplate("금액 및 계좌번호");

          await expectSent("오하늘", `2주|10|2,000,000/1,500,000/500,000`);
        });

        it("keeps amounts staff typed for the period they chose", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          typeInto("duration", "15");
          typeInto("fullPrice", "3,100,000");
          typeInto("grant", "2,300,000");
          typeInto("actualPrice", "800,000");

          await selectTemplate("금액 및 계좌번호");

          await expectSent("오하늘", `3주|15|3,100,000/2,300,000/800,000`);
        });

        describe("a link client whose list answers late", () => {
          const link = (id: number) => { mockSearchParams = new URLSearchParams({ clientId: String(id) }); };
          const listPending = () => mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
          const typeAmounts = () => {
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");
          };
          async function listArrives() {
            mockUseAllClients.mockReturnValue({ data: [stored10, open15, second10], isLoading: false });
            view.rerender(
              <QueryClientProvider client={new QueryClient()}>
                <NewMessagePage />
              </QueryClientProvider>,
            );
            await waitFor(() => expect(chip("조아라") ?? chip("오하늘")).toBeInTheDocument());
          }

          it("keeps all three amounts staff typed for the same type and period", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(32);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "15");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("조아라|3주|15|3,100,000/2,300,000/800,000"));
            const [request] = await send(1);
            expect(request!.message).toBe("조아라|3주|15|3,100,000/2,300,000/800,000");
            expect(JSON.stringify(request)).not.toContain("3,000,000");
          });

          it("keeps amounts staff typed for a period typed with leading zeros that is the client's own", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(32);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "015");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("조아라|3주|15|3,100,000/2,300,000/800,000"));
            const [request] = await send(1);
            expect(request!.message).toBe("조아라|3주|15|3,100,000/2,300,000/800,000");
          });

          it("keeps amounts typed for a period with leading zeros over the link client's own period", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "015");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("오하늘|3주|15|3,100,000/2,300,000/800,000"));
          });

          it("takes her stored amounts over what staff typed for no type or period, as a pick does", async () => {
            mockBranchTemplate(`{{name}}|${ALL}`);
            link(31);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
            expect(JSON.stringify(request)).not.toContain("3,100,000");
            expect(JSON.stringify(request)).not.toContain("2,300,000");
          });

          it("takes the table amounts when staff typed only some of the three", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(32);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
          });

          it("takes her stored amounts for a link client when nothing was typed, the same ones a pick gives", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
            expect(JSON.stringify(request)).not.toContain("2,300,000");
          });

          it("takes her stored amounts for a link client that loaded with the page", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            view = renderPage();
            await selectTemplate("지점 안내");

            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
            expect(JSON.stringify(request)).not.toContain("2,300,000");
          });

          it("takes her stored amounts on the price message itself when she loaded with the page", async () => {
            link(31);
            await openPrice();

            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
          });

          it("keeps the period staff typed, with the table's amounts for it, and none of her stored ones", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("duration", "15");

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
            expect(JSON.stringify(request)).not.toContain("2,000,000");
          });

          it("keeps the amounts staff typed for a period that is not hers, and none of her stored ones", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "15");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("오하늘|3주|15|3,100,000/2,300,000/800,000"));
            const [request] = await send(1);
            expect(request!.message).toBe("오하늘|3주|15|3,100,000/2,300,000/800,000");
            expect(JSON.stringify(request)).not.toContain("2,000,000");
          });

          it("keeps what staff typed for an amount her record has none of, beside the ones it has, on a template that is not the price message", async () => {
            const onlyTotal = priced({
              id: 34, name: "도하나", phone: "01034340000", duration: 10, fullPrice: "2,000,000",
            });
            mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
            link(34);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeAmounts();

            mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip("도하나")).toBeInTheDocument());

            expect(body().value).toBe("도하나|10|2,000,000/2,300,000/800,000");
            // The price message is quoted entirely from the table, with none of hers or of what staff typed.
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`도하나|2주|10|${T10}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`도하나|2주|10|${T10}`);
            expect(JSON.stringify(request)).not.toContain("2,000,000");
            expect(JSON.stringify(request)).not.toContain("3,100,000");
          });

          it("prices a record with only some of the amounts entirely from the table, never mixed with what staff typed for the others", async () => {
            const onlyTotal = priced({
              id: 34, name: "도하나", phone: "01034340000", duration: 10, fullPrice: "2,000,000",
            });
            mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
            link(34);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip("도하나")).toBeInTheDocument());
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`도하나|2주|10|${T10}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`도하나|2주|10|${T10}`);
            expect(JSON.stringify(request)).not.toContain("2,000,000");
          });

          // A record with only some of the amounts is not a quote: the price message first takes her
          // entirely from the table, whichever way she came and whatever staff typed before. What
          // staff edit on the price message after that is theirs.
          describe("a record with only a total, on the price message", () => {
            const onlyTotal = priced({
              id: 34, name: "도하나", phone: "01034340000", duration: 10, fullPrice: "2,000,000",
            });
            const BRANCH_ALL = `{{name}}|{{duration}}|${ALL}`;
            const expectOnlyTable = async () => {
              await waitFor(() => expect(body().value).toBe(`도하나|2주|10|${T10}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`도하나|2주|10|${T10}`);
              expect(JSON.stringify(request)).not.toContain("2,000,000");
              expect(JSON.stringify(request)).not.toContain("2,300,000/800,000");
            };

            it("quotes a client found by a search entirely from the table, not her total with the amounts staff typed", async () => {
              mockBranchTemplate(BRANCH_ALL);
              mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
              view = renderPage();
              await selectTemplate("지점 안내");
              await pick("도하나");
              typeInto("grant", "2,300,000");
              typeInto("actualPrice", "800,000");
              expect(body().value).toBe("도하나|10|2,000,000/2,300,000/800,000");

              await selectTemplate("금액 및 계좌번호");

              await expectOnlyTable();
            });

            it("quotes a client of a link that loaded with the page entirely from the table", async () => {
              mockBranchTemplate(BRANCH_ALL);
              mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
              link(34);
              view = renderPage();
              await selectTemplate("지점 안내");
              typeInto("grant", "2,300,000");
              typeInto("actualPrice", "800,000");

              await selectTemplate("금액 및 계좌번호");

              await expectOnlyTable();
            });

            it("quotes her entirely from the table when staff typed all three before her link answered", async () => {
              mockBranchTemplate(BRANCH_ALL);
              link(34);
              listPending();
              view = renderPage();
              await selectTemplate("지점 안내");
              typeAmounts();
              mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
              answerArrives();
              await waitFor(() => expect(chip("도하나")).toBeInTheDocument());

              await selectTemplate("금액 및 계좌번호");

              await expectOnlyTable();
            });

            it("keeps what staff edit on a template after the price message quoted her", async () => {
              mockBranchTemplate(BRANCH_ALL);
              mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
              view = renderPage();
              await selectTemplate("지점 안내");
              await pick("도하나");
              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toBe(`도하나|2주|10|${T10}`));

              await selectTemplate("지점 안내");
              typeInto("grant", "1,700,000");
              await selectTemplate("금액 및 계좌번호");

              await waitFor(() => expect(body().value).toBe("도하나|2주|10|2,300,000/1,700,000/500,000"));
              const [request] = await send(1);
              expect(request!.message).toBe("도하나|2주|10|2,300,000/1,700,000/500,000");
              expect(JSON.stringify(request)).not.toContain("2,000,000");
            });
          });

          // The same record on a template that shows only the total: her total comes back with her
          // period, as a late link's whole record does.
          it("gives her total back on a template that shows only it when the period typed before she arrived goes back to hers", async () => {
            const onlyTotal = priced({
              id: 34, name: "도하나", phone: "01034340000", duration: 10, fullPrice: "2,000,000",
            });
            mockBranchTemplate("{{name}}|{{duration}}|{{fullPrice}}");
            link(34);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("duration", "15");
            mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip("도하나")).toBeInTheDocument());
            expect(field("fullPrice").value).toBe("");

            typeInto("duration", "10");

            expect(field("fullPrice").value).toBe("2,000,000");
            expect(body().value).toBe("도하나|10|2,000,000");
            const [request] = await send(1);
            expect(request!.message).toBe("도하나|10|2,000,000");
          });

          it("keeps an amount edited after she arrived over her stored one", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            view = renderPage();
            await selectTemplate("지점 안내");

            await listArrives();
            expect(field("fullPrice").value).toBe("2,000,000");
            typeInto("fullPrice", "2,100,000");
            typeInto("grant", "1,600,000");
            typeInto("actualPrice", "500,000");
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,100,000/1,600,000/500,000"));
            const [request] = await send(1);
            expect(request!.message).toBe("오하늘|2주|10|2,100,000/1,600,000/500,000");
          });

          it("keeps the table amounts of a link client that loaded with the page", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(32);
            view = renderPage();
            await selectTemplate("지점 안내");

            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
          });

          // Her record comes first for her own period, also when staff were at another one before
          // she arrived: the way back to it gives her stored amounts, as a pick does.
          describe("her stored amounts when the period goes back to hers", () => {
            const BRANCH = `{{name}}|{{type}}|{{duration}}|${ALL}`;
            const openLate = async (content = BRANCH) => {
              mockBranchTemplate(content);
              link(31);
              listPending();
              view = renderPage();
              await selectTemplate("지점 안내");
            };
            const expectHers = () => {
              expect(field("fullPrice").value).toBe("2,000,000");
              expect(field("grant").value).toBe("1,500,000");
              expect(field("actualPrice").value).toBe("500,000");
            };
            const expectSentAsHers = async () => {
              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
              expect(JSON.stringify(request)).not.toContain("2,300,000");
              expect(JSON.stringify(request)).not.toContain("3,100,000");
            };

            describe("a record whose voucher type is not one a table knows", () => {
              const arriveWith = async (client: Client) => {
                mockUseAllClients.mockReturnValue({ data: [client, open15, second10], isLoading: false });
                view.rerender(
                  <QueryClientProvider client={new QueryClient()}>
                    <NewMessagePage />
                  </QueryClientProvider>,
                );
                await waitFor(() => expect(chip("오하늘")).toBeInTheDocument());
              };
              const WITH_WEEKS = `{{name}}|{{type}}|{{duration}}|{{weeks}}|${ALL}`;

              describe.each([["no type", null], ["an unknown type", "기타 유형"]] as const)("with %s", (_label, type) => {
                const noType = { ...stored10, type } as Client;

                it("holds them for the type staff typed before she arrived, and gives them back with her period", async () => {
                  await openLate();
                  typeInto("type", "A통합-2형");
                  typeInto("duration", "15");

                  await arriveWith(noType);
                  expect(field("fullPrice").value).toBe("");
                  typeInto("duration", "10");

                  // A record's own type, when a table knows none, stands in the field as a pick leaves it.
                  expect(field("type").value).toBe(type ?? "A통합-2형");
                  expectHers();
                  await expectSentAsHers();
                });

                it("keeps what staff typed for another period, and gives each back with its own", async () => {
                  await openLate();
                  if (type === null) typeInto("type", "A통합-2형");
                  typeInto("duration", "15");
                  typeAmounts();

                  await arriveWith(noType);
                  expect(field("fullPrice").value).toBe("3,100,000");
                  typeInto("duration", "10");
                  expectHers();
                  typeInto("duration", "15");

                  expect(field("fullPrice").value).toBe("3,100,000");
                  expect(field("grant").value).toBe("2,300,000");
                  expect(field("actualPrice").value).toBe("800,000");
                  typeInto("duration", "10");
                  await expectSentAsHers();
                });

              });

              describe("with no type, one typed after she arrived", () => {
                const noType = { ...stored10, type: null } as Client;

                it("binds them to the type staff type after she arrived, whichever box ends the edit", async () => {
                  await openLate();
                  typeInto("duration", "15");

                  await arriveWith(noType);
                  typeInto("type", "A통합-2형");
                  typeInto("duration", "10");

                  expectHers();
                  await expectSentAsHers();
                });

                it("gives them back when her period is reached through the weeks", async () => {
                  await openLate(WITH_WEEKS);
                  typeInto("weeks", "3");

                  await arriveWith(noType);
                  typeInto("type", "A통합-2형");
                  typeInto("weeks", "2");

                  expect(field("duration").value).toBe("10");
                  expectHers();
                  await expectSentAsHers();
                });

                it("gives them back when the type is typed before her period is reached, in a box that keeps the focus", async () => {
                  const user = typist();
                  await openLate();
                  await user.type(field("duration"), "15");
                  await user.tab();

                  await arriveWith(noType);
                  await user.type(field("type"), "A통합-2형");
                  await user.clear(field("duration"));
                  await user.type(field("duration"), "10");
                  await user.tab();

                  expectHers();
                  await expectSentAsHers();
                });

                it("does not mix them into another type, and gives them back with the one they were bound to", async () => {
                  await openLate();
                  typeInto("duration", "15");

                  await arriveWith(noType);
                  typeInto("type", "A통합-2형");
                  typeInto("duration", "10");
                  expectHers();
                  typeInto("type", "A가-2형");

                  expect(field("fullPrice").value).toBe("");
                  expect(field("grant").value).toBe("");
                  expect(field("actualPrice").value).toBe("");
                  typeInto("type", "A통합-2형");

                  expectHers();
                  await expectSentAsHers();
                });
              });

              it("does not hand the record without a type to a period she is not on record for", async () => {
                await openLate();
                typeInto("duration", "15");

                await arriveWith({ ...stored10, type: null });
                typeInto("type", "A통합-2형");
                typeInto("duration", "20");

                expect(field("fullPrice").value).toBe("");
                expect(field("grant").value).toBe("");
                expect(field("actualPrice").value).toBe("");
              });

              // A record with no voucher type, restored and typed the way a keyboard does it: one
              // letter at a time, in either order of the period and the type.
              describe("with no type, as a keyboard types it", () => {
                const noType = { ...stored10, type: null } as Client;
                const onlyTotal = { ...stored10, type: null, grant: null, actualPrice: null } as Client;
                const TYPE = "A통합-2형";
                const retypePeriod = async (user: ReturnType<typeof typist>, days: string) => {
                  await user.clear(field("duration"));
                  await user.type(field("duration"), days);
                  await user.tab();
                };
                const expectAmounts = (total: string, grant: string, actual: string) => {
                  expect(field("fullPrice").value).toBe(total);
                  expect(field("grant").value).toBe(grant);
                  expect(field("actualPrice").value).toBe(actual);
                };
                const expectOnlyHersSent = async () => {
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
                  expect(JSON.stringify(request)).not.toContain("2,300,000");
                  expect(JSON.stringify(request)).not.toContain("3,100,000");
                };

                it("keeps her amounts through every letter of the type typed after her period was restored", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  expectHers();
                  await user.click(field("type"));
                  for (const [index, letter] of [...TYPE].entries()) {
                    await user.keyboard(letter);
                    expect(field("type").value).toBe(TYPE.slice(0, index + 1));
                    // Not a type yet, and none of the letters is what her amounts are for.
                    if (index < TYPE.length - 1) expectHers();
                  }
                  await user.tab();

                  expectHers();
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                  await expectOnlyHersSent();
                });

                it("keeps them when the type is typed on top of what staff put there, before the period is restored", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await user.click(field("type"));
                  await user.keyboard(TYPE);
                  await retypePeriod(user, "10");

                  expectHers();
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                  await expectOnlyHersSent();
                });

                it("keeps an amount staff typed by hand after she arrived, through the letters of the type", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  typeInto("grant", "1,700,000");
                  await user.click(field("type"));
                  await user.keyboard(TYPE);
                  await user.tab();

                  expectAmounts("2,000,000", "1,700,000", "500,000");
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000"));
                  const [request] = await send(1);
                  expect(request!.message).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000");
                });

                it("does not bind them to a type staff typed only in part before she arrived", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");
                  await user.click(field("type"));
                  await user.keyboard("A");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  await user.click(field("type"));
                  await user.keyboard("통합-2형");
                  await user.tab();

                  expect(field("type").value).toBe(TYPE);
                  expectHers();
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                  await expectOnlyHersSent();
                });

                it("keeps her amounts and one edited by hand while the type is only started, once the type is typed in full", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  await user.click(field("type"));
                  await user.keyboard("A");
                  // The edit is not what binds her amounts to "A": the type does that, in full.
                  typeInto("grant", "1,700,000");
                  expectAmounts("2,000,000", "1,700,000", "500,000");
                  await user.keyboard("통합-2형");
                  await user.tab();

                  expect(field("type").value).toBe(TYPE);
                  expectAmounts("2,000,000", "1,700,000", "500,000");
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000"));
                  const [request] = await send(1);
                  expect(request!.message).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000");
                  expect(JSON.stringify(request)).not.toContain("2,300,000");
                });

                it("does not lose an amount edited by hand while the type is only started when another one is edited too", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  await user.click(field("type"));
                  await user.keyboard("A");
                  typeInto("grant", "1,700,000");
                  typeInto("actualPrice", "450,000");
                  await user.keyboard("통합-2형");
                  await user.tab();

                  expectAmounts("2,000,000", "1,700,000", "450,000");
                });

                describe("with a quote staff held for the same type and period before she arrived", () => {
                  const holdStaffQuote = async (user: ReturnType<typeof typist>) => {
                    await openLate();
                    typeInto("type", TYPE);
                    typeInto("duration", "10");
                    typeAmounts();
                    typeInto("duration", "15");
                    typeInto("type", "");
                    await user.tab();
                  };

                  it("gives her record's amounts first, whichever of the type and the period comes back first", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(noType);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");

                    expectHers();
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                    await expectOnlyHersSent();
                  });

                  it("gives her record's amounts first when the period comes back before the type", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(noType);
                    await retypePeriod(user, "10");
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();

                    expectHers();
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                    await expectOnlyHersSent();
                  });

                  it("keeps what staff held only for the roles her record has nothing for, and quotes the price message entirely from the table", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");

                    expectAmounts("2,000,000", "2,300,000", "800,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                    expect(JSON.stringify(request)).not.toContain("3,100,000");
                  });

                  // Her record has only the total, whichever of the period and the type was restored first.
                  it("keeps what staff held for the roles her record has nothing for when the period comes back before the type, and quotes the price message entirely from the table", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(onlyTotal);
                    await retypePeriod(user, "10");
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();

                    expectAmounts("2,000,000", "2,300,000", "800,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                    expect(JSON.stringify(request)).not.toContain("3,100,000");
                  });

                  it("keeps an amount edited by hand over what staff held when the type is finished", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(onlyTotal);
                    await retypePeriod(user, "10");
                    await user.click(field("type"));
                    await user.keyboard("A");
                    typeInto("grant", "1,700,000");
                    await user.keyboard("통합-2형");
                    await user.tab();

                    expectAmounts("2,000,000", "1,700,000", "800,000");
                  });

                  it("keeps an amount edited by hand over what staff held when it is edited after the type is finished", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(onlyTotal);
                    await retypePeriod(user, "10");
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();
                    typeInto("grant", "1,700,000");

                    expectAmounts("2,000,000", "1,700,000", "800,000");
                  });

                  it("keeps what staff held for the roles her record has nothing for when the type was typed before she arrived, and quotes the price message entirely from the table", async () => {
                    const user = typist();
                    await openLate();
                    typeInto("type", TYPE);
                    typeInto("duration", "10");
                    typeAmounts();
                    typeInto("duration", "15");
                    await user.tab();

                    await arriveWith(onlyTotal);
                    expect(field("type").value).toBe(TYPE);
                    await retypePeriod(user, "10");

                    expectAmounts("2,000,000", "2,300,000", "800,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                    expect(JSON.stringify(request)).not.toContain("3,100,000");
                  });

                  it("still lets her record speak first for the roles it has when the type was typed before she arrived", async () => {
                    const user = typist();
                    await openLate();
                    typeInto("type", TYPE);
                    typeInto("duration", "10");
                    typeAmounts();
                    typeInto("duration", "15");
                    await user.tab();

                    await arriveWith(noType);
                    await retypePeriod(user, "10");

                    expectHers();
                  });

                  it("does not give the held quote to another period or type", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(noType);
                    await user.click(field("type"));
                    await user.keyboard("A가-2형");
                    await retypePeriod(user, "10");

                    expect(field("fullPrice").value).not.toBe("3,100,000");
                    expect(field("grant").value).not.toBe("2,300,000");
                  });
                });

                // The price year is the table's, not the amounts a client or staff gave: when it moves the
                // table amounts that were held are given up and the others stay.
                describe("when the price year moves while a quote is held for another period", () => {
                  const noAmounts = { ...stored10, type: null, fullPrice: null, grant: null, actualPrice: null } as Client;
                  const moveYear = () => {
                    mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
                    view.rerender(
                      <QueryClientProvider client={new QueryClient()}>
                        <NewMessagePage />
                      </QueryClientProvider>,
                    );
                  };
                  const NOW10 = "1,734,000/462,000";

                  it("prices a record with only a total entirely from the table, and from the new year's when the year moves", async () => {
                    const user = typist();
                    await openLate();
                    await retypePeriod(user, "15");
                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");
                    // The table gives all three, none of them her total, and is of the year in effect.
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    await selectTemplate("지점 안내");
                    await retypePeriod(user, "15");

                    moveYear();
                    await retypePeriod(user, "10");

                    expect(field("fullPrice").value).toBe("2,000,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|2,196,000/${NOW10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|2,196,000/${NOW10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                    expect(JSON.stringify(request)).not.toContain("1,800,000");
                  });

                  it("keeps an amount staff typed by hand for the held quote, and gives the table's for the others", async () => {
                    const user = typist();
                    await openLate();
                    await arriveWith(noAmounts);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    await selectTemplate("지점 안내");
                    typeInto("grant", "1,700,000");
                    await retypePeriod(user, "15");

                    moveYear();
                    await retypePeriod(user, "10");

                    expect(field("grant").value).toBe("1,700,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,196,000/1,700,000/462,000"));
                    const [request] = await send(1);
                    expect(request!.message).toBe("오하늘|2주|10|2,196,000/1,700,000/462,000");
                  });

                  it("keeps an amount edited after the price message for the held quote of a record with only a total, and gives the new year's table for the others", async () => {
                    const user = typist();
                    await openLate();
                    await retypePeriod(user, "15");
                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    await selectTemplate("지점 안내");
                    typeInto("grant", "1,700,000");
                    await retypePeriod(user, "15");

                    moveYear();
                    await retypePeriod(user, "10");

                    expect(field("grant").value).toBe("1,700,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,196,000/1,700,000/462,000"));
                    const [request] = await send(1);
                    expect(request!.message).toBe("오하늘|2주|10|2,196,000/1,700,000/462,000");
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                  });

                  it("gives nothing back of a held quote that was only the old table's", async () => {
                    const user = typist();
                    await openLate();
                    await arriveWith(noAmounts);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    await selectTemplate("지점 안내");
                    await retypePeriod(user, "15");

                    moveYear();
                    await retypePeriod(user, "10");
                    await selectTemplate("금액 및 계좌번호");

                    await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,196,000/1,734,000/462,000"));
                    expect(body().value).not.toContain("2,300,000");
                  });
                });

                describe("with only some of the amounts on her record, on the price message", () => {
                  const restoreOnlyTotal = async (user: ReturnType<typeof typist>) => {
                    await openLate();
                    await retypePeriod(user, "15");
                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");
                    // Her partial record is hers for her period on a template that shows it.
                    expect(field("fullPrice").value).toBe("2,000,000");
                  };

                  it("quotes the whole table row, never her total beside the table's other amounts", async () => {
                    const user = typist();
                    await restoreOnlyTotal(user);

                    await selectTemplate("금액 및 계좌번호");

                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                  });

                  it("keeps it under the names of a template with other names for the amounts", async () => {
                    const user = typist();
                    mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}`);
                    link(31);
                    listPending();
                    view = renderPage();
                    await selectTemplate("지점 안내");
                    await retypePeriod(user, "15");
                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");
                    expect(field("totalPrice").value).toBe("2,000,000");

                    await selectTemplate("금액 및 계좌번호");

                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                  });

                  it("quotes another period from the table too", async () => {
                    const user = typist();
                    await restoreOnlyTotal(user);

                    await retypePeriod(user, "15");
                    await selectTemplate("금액 및 계좌번호");

                    await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
                    expect(body().value).not.toContain("2,000,000");
                  });
                });
              });
            });

            it("gives them back when the period typed before she arrived is changed to hers", async () => {
              await openLate();
              typeInto("duration", "15");

              await listArrives();
              expect(field("duration").value).toBe("15");
              expect(field("fullPrice").value).toBe("");
              typeInto("duration", "10");

              expectHers();
              await expectSentAsHers();
            });

            it("gives them back when the period is changed to hers in a box that has the focus, once the box is left", async () => {
              const user = typist();
              await openLate();
              await user.type(field("duration"), "15");
              await user.tab();

              await listArrives();
              await user.clear(field("duration"));
              await user.type(field("duration"), "10");
              expect(field("duration")).toHaveFocus();
              await user.tab();

              expectHers();
              await expectSentAsHers();
            });

            it("gives hers, not what staff typed and held for the same period, when she arrived after they went to another one", async () => {
              await openLate();
              typeInto("type", "A통합-2형");
              typeInto("duration", "10");
              typeAmounts();
              typeInto("duration", "15");
              expect(field("fullPrice").value).toBe("");

              await listArrives();
              typeInto("duration", "10");

              expectHers();
              await expectSentAsHers();
            });

            it("gives them back to every name the template has for them", async () => {
              await openLate("{{name}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");
              typeInto("serviceDuration", "15");

              await listArrives();
              typeInto("serviceDuration", "10");

              expect(field("totalPrice").value).toBe("2,000,000");
              expect(field("governmentGrant").value).toBe("1,500,000");
              expect(field("ownPrice").value).toBe("500,000");
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|10|${STORED}`);
            });

            it("keeps hers through other periods and amounts staff typed on the way, and gives each of theirs back", async () => {
              await openLate();
              typeInto("duration", "15");
              await listArrives();
              typeAmounts();
              typeInto("duration", "20");
              typeInto("fullPrice", "4,100,000");
              typeInto("grant", "3,000,000");
              typeInto("actualPrice", "1,100,000");
              typeInto("duration", "12");
              expect(field("fullPrice").value).toBe("");

              typeInto("duration", "20");
              expect(field("fullPrice").value).toBe("4,100,000");
              typeInto("duration", "15");
              expect(field("fullPrice").value).toBe("3,100,000");
              expect(field("actualPrice").value).toBe("800,000");
              typeInto("duration", "10");

              expectHers();
              await expectSentAsHers();
            });

            it("gives back what was adjusted by hand on her period, not her record, on a repeated switch", async () => {
              await openLate();
              typeInto("duration", "15");
              await listArrives();
              typeInto("duration", "10");
              expectHers();
              typeInto("fullPrice", "2,100,000");

              typeInto("duration", "15");
              expect(field("fullPrice").value).toBe("");
              typeInto("duration", "10");

              expect(field("fullPrice").value).toBe("2,100,000");
              expect(field("grant").value).toBe("1,500,000");
              expect(field("actualPrice").value).toBe("500,000");
            });

            it("keeps what staff typed and held for another period when hers is held beside it", async () => {
              await openLate();
              typeInto("type", "A통합-2형");
              typeInto("duration", "20");
              typeAmounts();
              typeInto("duration", "15");

              await listArrives();
              typeInto("duration", "20");
              expect(field("fullPrice").value).toBe("3,100,000");
              typeInto("duration", "10");

              expectHers();
              await expectSentAsHers();
            });
          });
        });

        it("fills all three amounts from the table for a client without stored amounts picked on a template with price fields", async () => {
          mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
          renderPage();
          await selectTemplate("지점 안내");
          await pick("조아라");

          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
          const [request] = await send(1);
          expect(request!.message).toBe(`조아라|3주|15|${T15}`);
        });

        it("fills all three amounts from the table for a client picked on a template without price fields", async () => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await pick("조아라");

          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
          expect(screen.getByRole("combobox", { name: "바우처 유형 *" })).toHaveTextContent("A통합-2형");
          expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toHaveTextContent("15일");
          const [request] = await send(1);
          expect(request!.message).toBe(`조아라|3주|15|${T15}`);
        });

        it("fills the amounts again when she goes to another period on the price message and back", async () => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await pick("조아라");
          await selectTemplate("금액 및 계좌번호");
          await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));

          await choose("서비스 기간 *", "10일");
          expect(body().value).toBe(`조아라|2주|10|${T10}`);
          await choose("서비스 기간 *", "15일");

          expect(body().value).toBe(`조아라|3주|15|${T15}`);
        });

        it("prices a stored-amount client picked on a template without price fields from her stored amounts", async () => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,000,000/1,500,000/500,000"));
        });

        it("prices a client picked again after she was removed on the price message", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          typeInto("duration", "15");
          removeChip("오하늘");
          await pick("오하늘");

          await selectTemplate("금액 및 계좌번호");

          await expectSent("오하늘", `2주|10|2,000,000/1,500,000/500,000`);
        });

        it("keeps each recipient's own period and amounts", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          typeInto("duration", "15");
          await pick("배보라");
          await pick("조아라");

          await selectTemplate("금액 및 계좌번호");

          const sent = await send(3);
          expect(sent.map((request) => request.message)).toEqual([
            `오하늘|3주|15|${T15}`,
            `배보라|2주|10|2,000,000/1,500,000/500,000`,
            `조아라|3주|15|${T15}`,
          ]);
        });

        // The period chosen on the price message itself. A complete stored quote is hers for her own
        // period and comes back with it; a record with only some of the amounts is not a quote, so
        // the table gives all three at every period, however she was brought to the screen.
        describe("on the price message's period selector", () => {
          const TYPE = "A통합-2형";
          const BRANCH = `{{name}}|{{type}}|{{duration}}|${ALL}`;
          const link = (id: number) => { mockSearchParams = new URLSearchParams({ clientId: String(id) }); };
          const withList = (...clients: Client[]) => mockUseAllClients.mockReturnValue({ data: clients, isLoading: false });
          const onlyTotal = priced({
            id: 35, name: "유다솜", phone: "01035350000", duration: 10, fullPrice: "2,000,000",
          });
          const noTypeTotal = { ...onlyTotal, type: null } as Client;
          const noTypeAll = { ...stored10, type: null } as Client;
          const retypePeriod = async (user: ReturnType<typeof typist>, days: string) => {
            await user.clear(field("duration"));
            await user.type(field("duration"), days);
            await user.tab();
          };
          const expectQuote = (name: string, days: number, amounts: string) =>
            waitFor(() => expect(body().value).toBe(`${name}|${days / 5}주|${days}|${amounts}`));
          const choosePeriod = (days: number) => choose("서비스 기간 *", `${days}일`);
          const sentOnce = async () => (await send(1))[0]!.message;
          type Arrival = "a pick" | "a link that loaded with the page" | "a link whose list answered late";
          // The price message is open when she arrives.
          const arrive = async (how: Arrival, client: Client) => {
            if (how === "a pick") {
              withList(client, open15, second10);
              view = renderPage();
              await selectTemplate("금액 및 계좌번호");
              await pick(client.name);
              return;
            }
            link(client.id);
            if (how === "a link that loaded with the page") {
              withList(client, open15, second10);
              view = renderPage();
            } else {
              mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
              view = renderPage();
            }
            await selectTemplate("금액 및 계좌번호");
            if (how === "a link whose list answered late") {
              withList(client, open15, second10);
              answerArrives();
            }
            await waitFor(() => expect(chip(client.name)).toBeInTheDocument());
          };
          const arrivals: Arrival[] = ["a pick", "a link that loaded with the page", "a link whose list answered late"];

          describe.each(arrivals)("with %s", (how) => {
            it("gives her complete stored quote back when the period goes 10, 15, 10", async () => {
              await arrive(how, stored10);
              await expectQuote("오하늘", 10, STORED);

              await choosePeriod(15);
              await expectQuote("오하늘", 15, T15);
              await choosePeriod(10);

              await expectQuote("오하늘", 10, STORED);
              const message = await sentOnce();
              expect(message).toBe(`오하늘|2주|10|${STORED}`);
              expect(message).not.toContain("2,300,000");
              expect(message).not.toContain("3,000,000");
            });

            it("keeps an amount edited by hand after she returns to her period", async () => {
              mockBranchTemplate(BRANCH);
              await arrive(how, stored10);
              await choosePeriod(15);
              await choosePeriod(10);
              await expectQuote("오하늘", 10, STORED);

              await selectTemplate("지점 안내");
              typeInto("grant", "1,700,000");
              await selectTemplate("금액 및 계좌번호");

              await expectQuote("오하늘", 10, "2,000,000/1,700,000/500,000");
              expect(await sentOnce()).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000");
            });

            it("quotes a record with only a total entirely from the table at every period", async () => {
              await arrive(how, onlyTotal);
              await expectQuote("유다솜", 10, T10);

              await choosePeriod(15);
              await expectQuote("유다솜", 15, T15);
              await choosePeriod(10);

              await expectQuote("유다솜", 10, T10);
              const message = await sentOnce();
              expect(message).toBe(`유다솜|2주|10|${T10}`);
              expect(message).not.toContain("2,000,000");
            });
          });

          it("gives an amount staff typed for a period back with it, and the table's at the others", async () => {
            mockBranchTemplate(BRANCH);
            withList(stored10, open15, second10);
            view = renderPage();
            await selectTemplate("지점 안내");
            await pick("조아라");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");
            await selectTemplate("금액 및 계좌번호");

            await choosePeriod(10);
            await expectQuote("조아라", 10, T10);
            await choosePeriod(15);

            await expectQuote("조아라", 15, "3,100,000/2,300,000/800,000");
            expect(await sentOnce()).toBe("조아라|3주|15|3,100,000/2,300,000/800,000");
          });

          // What was held before the price message took a record with only some of the amounts is
          // not a quote of it, whatever period it was held for; what staff edit after that is theirs,
          // and is given back with its period.
          describe("a record with only a total, and quotes held on a template", () => {
            const typeQuote = (full: string, grant: string, actual: string) => {
              typeInto("fullPrice", full);
              typeInto("grant", grant);
              typeInto("actualPrice", actual);
            };
            const openOnBranch = async (how: "a pick" | "a link that loaded with the page") => {
              mockBranchTemplate(BRANCH);
              if (how === "a pick") {
                withList(onlyTotal, open15, second10);
                view = renderPage();
                await selectTemplate("지점 안내");
                await pick(onlyTotal.name);
              } else {
                link(onlyTotal.id);
                withList(onlyTotal, open15, second10);
                view = renderPage();
                await selectTemplate("지점 안내");
                await waitFor(() => expect(chip(onlyTotal.name)).toBeInTheDocument());
              }
            };

            describe.each(["a pick", "a link that loaded with the page"] as const)("with %s", (how) => {
              it("quotes the whole table row at the period of a staff quote held before the price message", async () => {
                await openOnBranch(how);
                const user = typist();
                await retypePeriod(user, "15");
                typeQuote("3,100,000", "2,300,000", "800,000");
                await retypePeriod(user, "10");

                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await choosePeriod(15);

                await expectQuote("유다솜", 15, T15);
                const message = await sentOnce();
                expect(message).toBe(`유다솜|3주|15|${T15}`);
                expect(message).not.toContain("3,100,000");
                expect(message).not.toContain("2,000,000");
              });

              it("gives a staff quote held after the price message back with its period", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                const user = typist();
                await retypePeriod(user, "15");
                typeQuote("3,100,000", "2,300,000", "800,000");
                await retypePeriod(user, "10");

                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await choosePeriod(15);

                await expectQuote("유다솜", 15, "3,100,000/2,300,000/800,000");
                expect(await sentOnce()).toBe("유다솜|3주|15|3,100,000/2,300,000/800,000");
              });

              it("keeps an amount edited after the price message through a branch template's period 10, 15, 10, and quotes the others from the table", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                const user = typist();
                await retypePeriod(user, "15");
                await retypePeriod(user, "10");
                typeInto("grant", "1,700,000");

                await selectTemplate("금액 및 계좌번호");

                await expectQuote("유다솜", 10, "2,300,000/1,700,000/500,000");
                expect(await sentOnce()).toBe("유다솜|2주|10|2,300,000/1,700,000/500,000");
              });

              it("keeps an amount edited after the price message when its quote was held for another period and comes back", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("grant", "1,700,000");
                const user = typist();
                await retypePeriod(user, "15");
                await retypePeriod(user, "10");

                await selectTemplate("금액 및 계좌번호");

                await expectQuote("유다솜", 10, "2,300,000/1,700,000/500,000");
                expect(await sentOnce()).toBe("유다솜|2주|10|2,300,000/1,700,000/500,000");
              });

              // A 15-day quote staff held before the price message took the table is not a quote of
              // it, but an amount edited after is theirs, whichever way the period comes back.
              const holdQuoteAt15BeforePrice = async () => {
                await openOnBranch(how);
                const user = typist();
                await retypePeriod(user, "15");
                typeQuote("3,100,000", "2,300,000", "800,000");
                await retypePeriod(user, "10");
                return user;
              };

              it("keeps a total edited after the price message through the selector's 10, 15, 10, over a quote held before it", async () => {
                await holdQuoteAt15BeforePrice();
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("fullPrice", "2,200,000");
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, "2,200,000/1,800,000/500,000");

                await choosePeriod(15);
                await expectQuote("유다솜", 15, T15);
                await choosePeriod(10);

                await expectQuote("유다솜", 10, "2,200,000/1,800,000/500,000");
                const message = await sentOnce();
                expect(message).toBe("유다솜|2주|10|2,200,000/1,800,000/500,000");
                expect(message).not.toContain("3,100,000");
              });

              it("keeps a grant edited after the price message through a branch template's 10, 15, 10, over a quote held before it", async () => {
                const user = await holdQuoteAt15BeforePrice();
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("grant", "1,700,000");
                await retypePeriod(user, "15");
                await retypePeriod(user, "10");

                await selectTemplate("금액 및 계좌번호");

                await expectQuote("유다솜", 10, "2,300,000/1,700,000/500,000");
                expect(await sentOnce()).toBe("유다솜|2주|10|2,300,000/1,700,000/500,000");
              });

              it("keeps a grant edited after the price message through the selector's 10, 15, 10, over a quote held before it", async () => {
                await holdQuoteAt15BeforePrice();
                await selectTemplate("금액 및 계좌번호");
                await selectTemplate("지점 안내");
                typeInto("grant", "1,700,000");
                await selectTemplate("금액 및 계좌번호");

                await choosePeriod(15);
                await expectQuote("유다솜", 15, T15);
                await choosePeriod(10);

                await expectQuote("유다솜", 10, "2,300,000/1,700,000/500,000");
                expect(await sentOnce()).toBe("유다솜|2주|10|2,300,000/1,700,000/500,000");
              });

              it("does not carry an edit of one period to another that was held", async () => {
                await holdQuoteAt15BeforePrice();
                await selectTemplate("금액 및 계좌번호");
                await selectTemplate("지점 안내");
                typeInto("fullPrice", "2,250,000");
                await selectTemplate("금액 및 계좌번호");

                await choosePeriod(15);

                await expectQuote("유다솜", 15, T15);
                const message = await sentOnce();
                expect(message).not.toContain("2,250,000");
                expect(message).not.toContain("3,100,000");
              });

              // An amount staff emptied by hand after the price message stays empty, whatever else is
              // edited and whichever way the period goes and comes back: the quote held before the
              // price message, a branch template and the selector never give it back from the table.
              describe.each([
                ["total", "fullPrice", "{{fullPrice}}/1,800,000/500,000", "2,150,000/1,800,000/500,000"],
                ["grant", "grant", "2,300,000/{{grant}}/500,000", "2,300,000/1,750,000/500,000"],
              ] as const)("an amount cleared by hand (%s) after the price message", (_label, role, cleared, filled) => {
                const clearOverQuoteHeldBeforePrice = async (alsoEdit?: () => void) => {
                  const user = await holdQuoteAt15BeforePrice();
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);
                  await selectTemplate("지점 안내");
                  typeInto(role, "");
                  alsoEdit?.();
                  await selectTemplate("금액 및 계좌번호");
                  return user;
                };
                const expectRefusedThenFilledByHand = async () => {
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                  await selectTemplate("지점 안내");
                  typeInto(role, role === "grant" ? "1,750,000" : "2,150,000");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, filled);
                  expect(await sentOnce()).toBe(`유다솜|2주|10|${filled}`);
                };

                it("stays empty through the selector's 10, 15, 10", async () => {
                  await clearOverQuoteHeldBeforePrice();
                  await expectQuote("유다솜", 10, cleared);

                  await choosePeriod(15);
                  await expectQuote("유다솜", 15, T15);
                  await choosePeriod(10);

                  await expectQuote("유다솜", 10, cleared);
                  await expectRefusedThenFilledByHand();
                });

                it("stays empty through a branch template's 10, 15, 10", async () => {
                  const user = await clearOverQuoteHeldBeforePrice();
                  await selectTemplate("지점 안내");
                  await retypePeriod(user, "15");
                  await retypePeriod(user, "10");

                  await selectTemplate("금액 및 계좌번호");

                  await expectQuote("유다솜", 10, cleared);
                  await expectRefusedThenFilledByHand();
                });

                it("stays empty when another amount of the same quote was edited too", async () => {
                  const other = role === "grant" ? "actualPrice" : "grant";
                  await clearOverQuoteHeldBeforePrice(() => typeInto(other, "400,000"));
                  const around = (text: string) => text.split("/").map((part, index) =>
                    part.startsWith("{{") ? part : index === (role === "grant" ? 2 : 1) ? "400,000" : part).join("/");
                  await expectQuote("유다솜", 10, around(cleared));

                  await choosePeriod(15);
                  await choosePeriod(10);

                  await expectQuote("유다솜", 10, around(cleared));
                  expect(body().value).not.toContain(role === "grant" ? "1,800,000/" : "2,300,000/");
                });
              });

              it("keeps a grant cleared by hand empty when the price year moves while its quote is held", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("grant", "");
                const user = typist();
                await retypePeriod(user, "15");

                mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
                answerArrives();
                await retypePeriod(user, "10");

                expect(field("grant").value).toBe("");
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, "2,196,000/{{grant}}/462,000");
                fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                await act(async () => {});
                expect(sentRequests()).toHaveLength(0);
                expect(body().value).not.toContain("1,734,000");
              });

              it("keeps a total cleared by hand empty when the price year moves under the selector's 10, 15, 10", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("fullPrice", "");
                await selectTemplate("금액 및 계좌번호");
                await choosePeriod(15);
                await expectQuote("유다솜", 15, T15);

                mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
                answerArrives();
                await choosePeriod(10);

                await expectQuote("유다솜", 10, "{{fullPrice}}/1,734,000/462,000");
                fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                await act(async () => {});
                expect(sentRequests()).toHaveLength(0);
                expect(body().value).not.toContain("2,196,000");
              });

              it("keeps what staff wrote when the table of the same year is fetched again", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("grant", "0");
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, "2,300,000/0/500,000");
                fireEvent.change(body(), { target: { value: "직접 쓴 안내" } });

                const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => {
                  const answer = table(type, year);
                  return { ...answer, data: answer.data.map((row: { duration: string }) =>
                    row.duration === "10" ? { ...row, fullPrice: "2330000" } : row) };
                });
                answerArrives();

                await act(async () => {});
                expect(body().value).toBe("직접 쓴 안내");
                expect(await sentOnce()).toBe("직접 쓴 안내");
              });

              // A quote with an amount edited by hand that has come back from another period is not
              // rewritten by a table of the same year that is fetched again.
              describe.each([
                ["the selector's", async () => { await choosePeriod(15); await choosePeriod(10); }],
                ["a branch template's", async () => {
                  await selectTemplate("지점 안내");
                  const user = typist();
                  await retypePeriod(user, "15");
                  await retypePeriod(user, "10");
                  await selectTemplate("금액 및 계좌번호");
                }],
              ] as const)("after %s 10, 15, 10", (_label, roundTrip) => {
                it.each([["", false], [" over a quote held before the price message", true]] as const)("keeps the body staff wrote when the table of the same year is fetched again%s", async (_held, heldBefore) => {
                  if (heldBefore) await holdQuoteAt15BeforePrice();
                  else await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);
                  await selectTemplate("지점 안내");
                  typeInto("grant", "0");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, "2,300,000/0/500,000");
                  await roundTrip();
                  await expectQuote("유다솜", 10, "2,300,000/0/500,000");
                  fireEvent.change(body(), { target: { value: "직접 쓴 안내" } });

                  const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                  mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => {
                    const answer = table(type, year);
                    return { ...answer, data: answer.data.map((row: { duration: string }) =>
                      row.duration === "10" ? { ...row, fullPrice: "2330000" } : row) };
                  });
                  answerArrives();

                  await act(async () => {});
                  expect(body().value).toBe("직접 쓴 안내");
                  expect(await sentOnce()).toBe("직접 쓴 안내");
                });
              });

              // A grant staff cleared at a period whose table row is missing stays cleared for that
              // period alone: its basis is kept, so no other period is held back and the cleared grant
              // is not given back when the row arrives.
              describe("with a grant cleared at a period that has no table row", () => {
                let rowAt10: boolean;
                const clearGrantAtRowlessPeriod = async (heldBeforePrice = false) => {
                  rowAt10 = false;
                  const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                  mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => {
                    const answer = table(type, year);
                    const rows = answer.data.filter((row: { duration: string }) => rowAt10 || row.duration !== "10");
                    return {
                      ...answer,
                      data: answer.data.length === 0 ? rows : [
                        ...rows,
                        { id: 20, type, duration: "20", fullPrice: "4000000", grant: "3000000", actualPrice: "1000000", year },
                      ],
                    };
                  });
                  if (heldBeforePrice) await holdQuoteAt15BeforePrice();
                  else await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, "{{fullPrice}}/{{grant}}/{{actualPrice}}");
                  await selectTemplate("지점 안내");
                  typeInto("grant", "1,800,000");
                  typeInto("grant", "");
                  const user = typist();
                  await retypePeriod(user, "15");
                  await retypePeriod(user, "10");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, "{{fullPrice}}/{{grant}}/{{actualPrice}}");
                };

                it.each([["", false], [" over a quote held before the price message", true]] as const)("quotes a period chosen after it from its own row%s", async (_held, heldBefore) => {
                  await clearGrantAtRowlessPeriod(heldBefore);

                  await choosePeriod(20);

                  await expectQuote("유다솜", 20, "4,000,000/3,000,000/1,000,000");
                  expect(await sentOnce()).toBe("유다솜|4주|20|4,000,000/3,000,000/1,000,000");
                });

                it.each([["", false], [" over a quote held before the price message", true]] as const)("keeps the grant empty when the row arrives and that period is chosen again%s", async (_held, heldBefore) => {
                  await clearGrantAtRowlessPeriod(heldBefore);
                  await choosePeriod(20);

                  rowAt10 = true;
                  answerArrives();
                  await choosePeriod(10);

                  await expectQuote("유다솜", 10, "2,300,000/{{grant}}/500,000");
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                  expect(body().value).not.toContain("1,800,000");
                });
              });

              // The same when the quote is given back at the moment its period has no row in the table,
              // over a quote held before the price message: the cleared grant is of that period alone.
              describe("with a grant cleared whose period's table row is missing when it comes back", () => {
                let rowAt10: boolean;
                const clearThenLoseRow = async () => {
                  rowAt10 = true;
                  const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                  mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => {
                    const answer = table(type, year);
                    const rows = answer.data.filter((row: { duration: string }) => rowAt10 || row.duration !== "10");
                    return {
                      ...answer,
                      data: answer.data.length === 0 ? rows : [
                        ...rows,
                        { id: 20, type, duration: "20", fullPrice: "4000000", grant: "3000000", actualPrice: "1000000", year },
                      ],
                    };
                  });
                  await holdQuoteAt15BeforePrice();
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);
                  await selectTemplate("지점 안내");
                  typeInto("grant", "");
                  await selectTemplate("금액 및 계좌번호");
                  await choosePeriod(15);
                  await expectQuote("유다솜", 15, T15);

                  fireEvent.keyDown(screen.getByRole("combobox", { name: "서비스 기간 *" }), { key: "ArrowDown" });
                  const option = await screen.findByRole("option", { name: "10일" });
                  rowAt10 = false;
                  fireEvent.click(option);
                  await act(async () => {});
                };

                it("quotes a period chosen after it from its own row", async () => {
                  await clearThenLoseRow();

                  await choosePeriod(20);

                  await expectQuote("유다솜", 20, "4,000,000/3,000,000/1,000,000");
                  expect(await sentOnce()).toBe("유다솜|4주|20|4,000,000/3,000,000/1,000,000");
                });

                it("keeps the grant empty when the row arrives and that period is chosen again", async () => {
                  await clearThenLoseRow();
                  await choosePeriod(20);

                  rowAt10 = true;
                  answerArrives();
                  await choosePeriod(10);

                  await expectQuote("유다솜", 10, "2,300,000/{{grant}}/500,000");
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                  expect(body().value).not.toContain("1,800,000");
                });
              });

              // After the price message took the table, one or two amounts edited for another period
              // are kept, and the table gives the others at that period's row; an amount cleared by
              // hand is not filled again, and with no table there is nothing to give.
              describe("with only some of the amounts edited for another period", () => {
                const editAt15 = async (edit: () => void) => {
                  await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);
                  await selectTemplate("지점 안내");
                  const user = typist();
                  await retypePeriod(user, "15");
                  edit();
                  return user;
                };

                it("fills the untouched amounts from the table when the draft arrives at the price message", async () => {
                  await editAt15(() => typeInto("grant", "2,100,000"));

                  await selectTemplate("금액 및 계좌번호");

                  await expectQuote("유다솜", 15, "3,000,000/2,100,000/800,000");
                  expect(await sentOnce()).toBe("유다솜|3주|15|3,000,000/2,100,000/800,000");
                });

                it("fills two untouched amounts around one edited, and one around two edited", async () => {
                  await editAt15(() => {
                    typeInto("fullPrice", "3,100,000");
                    typeInto("actualPrice", "900,000");
                  });

                  await selectTemplate("금액 및 계좌번호");

                  await expectQuote("유다솜", 15, "3,100,000/2,200,000/900,000");
                  expect(await sentOnce()).toBe("유다솜|3주|15|3,100,000/2,200,000/900,000");
                });

                it("fills them when the edited period comes back by the price message's selector", async () => {
                  const user = await editAt15(() => typeInto("grant", "2,100,000"));
                  await retypePeriod(user, "10");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);

                  await choosePeriod(15);
                  await expectQuote("유다솜", 15, "3,000,000/2,100,000/800,000");
                  await choosePeriod(10);
                  await expectQuote("유다솜", 10, T10);
                  await choosePeriod(15);

                  await expectQuote("유다솜", 15, "3,000,000/2,100,000/800,000");
                  expect(await sentOnce()).toBe("유다솜|3주|15|3,000,000/2,100,000/800,000");
                });

                it("keeps an amount cleared by hand empty", async () => {
                  await editAt15(() => {
                    typeInto("grant", "2,100,000");
                    typeInto("fullPrice", "3,100,000");
                    typeInto("fullPrice", "");
                  });

                  await selectTemplate("금액 및 계좌번호");

                  await expectQuote("유다솜", 15, "{{fullPrice}}/2,100,000/800,000");
                  expect(body().value).not.toContain("3,000,000");
                });

                it("keeps an amount cleared by hand empty when its period comes back by the selector", async () => {
                  const user = await editAt15(() => {
                    typeInto("grant", "2,100,000");
                    typeInto("fullPrice", "3,100,000");
                    typeInto("fullPrice", "");
                  });
                  await retypePeriod(user, "10");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);

                  await choosePeriod(15);

                  await expectQuote("유다솜", 15, "{{fullPrice}}/2,100,000/800,000");
                });

                it("fills the untouched amounts once the table of that period arrives late, and not before", async () => {
                  const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                  let arrived = false;
                  mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) =>
                    arrived ? table(type, year) : { data: [], isLoading: true });
                  await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await selectTemplate("지점 안내");
                  await retypePeriod(typist(), "15");
                  typeInto("grant", "2,100,000");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 15, "{{fullPrice}}/2,100,000/{{actualPrice}}");

                  arrived = true;
                  answerArrives();

                  await expectQuote("유다솜", 15, "3,000,000/2,100,000/800,000");
                  expect(await sentOnce()).toBe("유다솜|3주|15|3,000,000/2,100,000/800,000");
                });

                it("fills nothing it is not given when no table row exists at the period", async () => {
                  await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await selectTemplate("지점 안내");
                  await retypePeriod(typist(), "20");
                  typeInto("grant", "2,100,000");

                  await selectTemplate("금액 및 계좌번호");

                  await waitFor(() => expect(body().value).toBe("유다솜|4주|20|{{fullPrice}}/2,100,000/{{actualPrice}}"));
                });
              });
            });
          });

          // A late link whose record has no voucher type: staff typed a period before she arrived,
          // and the type and the restored period are typed after, in either order.
          describe.each([
            ["the type, then her period", async (user: ReturnType<typeof typist>) => {
              typeInto("type", TYPE);
              await retypePeriod(user, "10");
            }],
            ["her period, then the type", async (user: ReturnType<typeof typist>) => {
              await retypePeriod(user, "10");
              typeInto("type", TYPE);
            }],
          ] as const)("a late link with no voucher type, %s", (_order, restore) => {
            const open = async (client: Client) => {
              mockBranchTemplate(BRANCH);
              link(client.id);
              mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
              view = renderPage();
              await selectTemplate("지점 안내");
              const user = typist();
              await retypePeriod(user, "15");
              withList(client, open15, second10);
              answerArrives();
              await waitFor(() => expect(chip(client.name)).toBeInTheDocument());
              await restore(user);
              return user;
            };

            it("quotes a record with only a total entirely from the table, also after the selector", async () => {
              await open(noTypeTotal);
              await selectTemplate("금액 및 계좌번호");
              await expectQuote("유다솜", 10, T10);

              await choosePeriod(15);
              await expectQuote("유다솜", 15, T15);
              await choosePeriod(10);

              await expectQuote("유다솜", 10, T10);
              const message = await sentOnce();
              expect(message).toBe(`유다솜|2주|10|${T10}`);
              expect(message).not.toContain("2,000,000");
              expect(message).not.toContain("2,196,000");
            });

            it("gives a complete record back as hers after the selector", async () => {
              await open(noTypeAll);
              await selectTemplate("금액 및 계좌번호");
              await expectQuote("오하늘", 10, STORED);

              await choosePeriod(15);
              await expectQuote("오하늘", 15, T15);
              await choosePeriod(10);

              await expectQuote("오하늘", 10, STORED);
              expect(await sentOnce()).toBe(`오하늘|2주|10|${STORED}`);
            });
          });
        });

        // The way a keyboard types it on a late link with no voucher type: a period staff typed before
        // she arrived, then the period she is on record for and her type, one letter at a time, in
        // either order. Her complete record is hers on the price message and when the selector comes back.
        describe("a late link with no voucher type, typed one letter at a time", () => {
          const KEYBOARD_TYPE = "A가-1형";
          const BRANCH_TYPED = `{{name}}|{{type}}|{{duration}}|${ALL}`;
          const typeless = (client: Client) => ({ ...client, type: null }) as Client;
          const restorePeriod = async (user: ReturnType<typeof typist>) => {
            await user.clear(field("duration"));
            await user.type(field("duration"), "10");
            await user.tab();
          };
          const restoreType = async (user: ReturnType<typeof typist>) => {
            await user.click(field("type"));
            await user.keyboard(KEYBOARD_TYPE);
            await user.tab();
          };
          const orders = [
            ["the period, then the type", async (user: ReturnType<typeof typist>) => {
              await restorePeriod(user);
              await restoreType(user);
            }],
            ["the type, then the period", async (user: ReturnType<typeof typist>) => {
              await restoreType(user);
              await restorePeriod(user);
            }],
          ] as const;
          const openAt15 = async (client: Client) => {
            mockBranchTemplate(BRANCH_TYPED);
            mockSearchParams = new URLSearchParams({ clientId: String(client.id) });
            mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
            view = renderPage();
            await selectTemplate("지점 안내");
            const user = typist();
            await user.type(field("duration"), "15");
            await user.tab();
            mockUseAllClients.mockReturnValue({ data: [client, open15, second10], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip(client.name)).toBeInTheDocument());
            return user;
          };

          describe.each(orders)("restoring %s", (_order, restore) => {
            it("gives her complete stored quote back when the price message's period goes 10, 15, 10", async () => {
              const user = await openAt15(typeless(stored10));
              await restore(user);
              expect(field("fullPrice").value).toBe("2,000,000");

              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
              await choose("서비스 기간 *", "15일");
              await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
              await choose("서비스 기간 *", "10일");

              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
              expect(JSON.stringify(request)).not.toContain("2,300,000");
              expect(JSON.stringify(request)).not.toContain("2,196,000");
            });

            it("quotes a record with only some of the amounts entirely from the table at every period", async () => {
              const user = await openAt15({ ...typeless(stored10), grant: null, actualPrice: null } as Client);
              await restore(user);

              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
              await choose("서비스 기간 *", "15일");
              await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
              await choose("서비스 기간 *", "10일");

              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
              expect(JSON.stringify(request)).not.toContain("2,000,000");
            });
          });

          it("keeps an amount edited by hand while the type is only started, over a quote staff held for the type", async () => {
            mockBranchTemplate(BRANCH_TYPED);
            mockSearchParams = new URLSearchParams({ clientId: String(stored10.id) });
            mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
            view = renderPage();
            await selectTemplate("지점 안내");
            const user = typist();
            typeInto("type", KEYBOARD_TYPE);
            typeInto("duration", "10");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");
            typeInto("duration", "15");
            typeInto("type", "");
            await user.tab();
            mockUseAllClients.mockReturnValue({ data: [typeless(stored10), open15, second10], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip("오하늘")).toBeInTheDocument());

            await restorePeriod(user);
            await user.click(field("type"));
            await user.keyboard("A");
            typeInto("grant", "1,700,000");
            await user.keyboard("가-1형");
            await user.tab();

            expect(field("type").value).toBe(KEYBOARD_TYPE);
            expect(field("fullPrice").value).toBe("2,000,000");
            expect(field("grant").value).toBe("1,700,000");
            expect(field("actualPrice").value).toBe("500,000");
          });
        });

        describe("on the template the period is edited on", () => {
          const DIRECT = `{{name}}|{{duration}}|${ALL}`;
          const STORED_AMOUNTS = "2,000,000/1,500,000/500,000";
          const openDirect = async (content = DIRECT) => {
            mockBranchTemplate(content);
            await openPrice();
            await selectTemplate("지점 안내");
            await pick("오하늘");
          };
          const sendRefused = async () => {
            fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
            await act(async () => {});
            expect(sentRequests()).toHaveLength(0);
          };

          it("takes the stale amounts off at once and refuses to send without them", async () => {
            await openDirect();
            expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

            typeInto("duration", "15");

            expect(body().value).toBe(`오하늘|15|${NONE}`);
            expect(field("fullPrice").value).toBe("");
            await sendRefused();
            expect(screen.getAllByText("입력해 주세요").length).toBeGreaterThan(0);
          });

          it("fills the table amounts when she then goes to the price message", async () => {
            await openDirect();
            typeInto("duration", "15");
            await sendRefused();

            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          });

          it("keeps the table amounts on the template after the price message gave them", async () => {
            await openDirect();
            typeInto("duration", "15");
            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));

            await selectTemplate("지점 안내");

            await expectSent("오하늘", `15|${T15}`);
          });

          it("sends amounts staff typed for the new period", async () => {
            await openDirect();
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            await expectSent("오하늘", "15|3,100,000/2,300,000/800,000");
          });

          it("refuses amounts typed only in part", async () => {
            await openDirect();
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");

            expect(body().value).toBe("오하늘|15|3,100,000/{{grant}}/{{actualPrice}}");
            await sendRefused();

            typeInto("grant", "2,300,000");
            await sendRefused();
            typeInto("actualPrice", "800,000");
            const [request] = await send(1);
            expect(request!.message).toBe("오하늘|15|3,100,000/2,300,000/800,000");
          });

          it("gives her amounts back when the period is cleared and typed again as it was", async () => {
            await openDirect();

            typeInto("duration", "");
            typeInto("duration", "1");
            expect(body().value).toBe(`오하늘|1|${NONE}`);
            typeInto("duration", "10");

            await expectSent("오하늘", `10|${STORED_AMOUNTS}`);
          });

          it("holds an unfinished period's amounts for sending but does not lose them", async () => {
            await openDirect();

            typeInto("duration", "");
            expect(body().value).toBe(`오하늘|{{duration}}|${STORED_AMOUNTS}`);
            await sendRefused();
            typeInto("duration", "1a");
            await sendRefused();
            expect(screen.getAllByText("금액을 확인해 주세요").length).toBeGreaterThan(0);
            typeInto("duration", "010");

            await expectSent("오하늘", `010|${STORED_AMOUNTS}`);
          });

          it("takes another period's amounts off too when she goes back and forth", async () => {
            await openDirect();
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            typeInto("duration", "10");
            expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
            typeInto("duration", "15");

            expect(body().value).toBe("오하늘|15|3,100,000/2,300,000/800,000");
          });

          it("keeps amounts when the type is typed by another spelling of the same type", async () => {
            await openDirect(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            const type = field("type").value;

            typeInto("type", type.replace(/-/g, " "));

            expect(body().value).toContain(STORED_AMOUNTS);
            typeInto("type", "A가-2형");
            expect(body().value).toBe(`오하늘|A가-2형|10|${NONE}`);
            await sendRefused();
          });

          it("follows the weeks and the aliases of the price fields", async () => {
            await openDirect("{{name}}|{{serviceWeeks}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");
            expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);

            typeInto("serviceWeeks", "3");

            expect(body().value).toBe("오하늘|3|15|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");
            await sendRefused();
            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
          });

          it("matches a period typed with leading zeros to its table row when she goes to the price message", async () => {
            await openDirect();

            typeInto("duration", "015");

            expect(body().value).toBe(`오하늘|015|${NONE}`);
            expect(field("duration").value).toBe("015");
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toHaveTextContent("15일");
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          });

          it("keeps what was typed on the template until the price message takes the row", async () => {
            await openDirect();

            typeInto("duration", "0");
            typeInto("duration", "01");
            typeInto("duration", "015");
            expect(field("duration").value).toBe("015");

            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            await selectTemplate("지점 안내");

            expect(field("duration").value).toBe("15");
            await expectSent("오하늘", `15|${T15}`);
          });

          it.each([
            ["the weeks", "serviceWeeks", "3"],
            ["the period", "serviceDuration", "015"],
          ] as const)("prices %s edited by its alias from the table on the price message", async (_label, key, value) => {
            await openDirect("{{name}}|{{serviceWeeks}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");

            typeInto(key, value);
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          });

          it("gives her stored quote back, under every alias, when she returns from a period chosen on the price message", async () => {
            await openDirect("{{name}}|{{serviceWeeks}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");
            typeInto("serviceWeeks", "3");
            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));

            await choose("서비스 기간 *", "10일");
            await selectTemplate("지점 안내");

            expect(field("serviceWeeks").value).toBe("2");
            expect(field("serviceDuration").value).toBe("10");
            expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
            await expectSent("오하늘", `2|10|${STORED_AMOUNTS}`);
          });

          it("keeps amounts typed on an alias template when the period is typed with leading zeros as it was", async () => {
            await openDirect("{{name}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");

            typeInto("serviceDuration", "010");

            await expectSent("오하늘", `010|${STORED_AMOUNTS}`);
          });

          it("keeps amounts typed for a period with leading zeros and shows the table's period", async () => {
            await openDirect();
            typeInto("duration", "015");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("오하늘|3주|15|3,100,000/2,300,000/800,000"));
          });

          it("restores only the amounts held for the period she returns to, never the other period's", async () => {
            await openDirect();
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");
            typeInto("duration", "10");
            expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

            typeInto("duration", "15");

            expect(body().value).toBe("오하늘|15|3,100,000/{{grant}}/{{actualPrice}}");
            await sendRefused();
          });

          it("does not bring back another year's table amounts once the year was chosen again", async () => {
            await openDirect();
            await selectTemplate("금액 및 계좌번호");
            await chooseYear(NOW);
            await choose("서비스 기간 *", "10일");
            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${AMOUNTS[NOW]}`));
            await selectTemplate("지점 안내");
            typeInto("duration", "15");
            await selectTemplate("금액 및 계좌번호");
            await chooseYear(NEXT);
            await choose("서비스 기간 *", "15일");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            await selectTemplate("지점 안내");

            typeInto("duration", "10");

            expect(body().value).toBe(`오하늘|10|${NONE}`);
            await sendRefused();
          });

          it("keeps amounts a record gave for its period from another period typed with the missing type", async () => {
            mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
            await openDirect(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            expect(body().value).toBe(`오하늘|{{type}}|10|${STORED_AMOUNTS}`);

            typeInto("duration", "15");
            typeInto("type", "A가-2형");

            expect(body().value).toBe(`오하늘|A가-2형|15|${NONE}`);
            await sendRefused();
          });

          it("keeps amounts typed before the type for the type and period that come", async () => {
            mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
            await openDirect(`{{name}}|{{type}}|{{duration}}|${ALL}`);

            typeInto("type", "A가-2형");

            await expectSent("오하늘", `A가-2형|10|${STORED_AMOUNTS}`);
          });

          it("refuses an unfinished period beside amounts the price message loaded for another one", async () => {
            await openDirect();
            typeInto("duration", "15");
            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            await selectTemplate("지점 안내");

            typeInto("duration", "1a");

            expect(body().value).toBe(`오하늘|1a|${T15}`);
            await sendRefused();
          });

          describe("a weeks entry that is not whole weeks", () => {
            const WEEKS = "{{name}}|{{serviceWeeks}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}";

            it("leaves the period open instead of keeping the earlier one", async () => {
              await openDirect(WEEKS);

              typeInto("serviceWeeks", "3a");

              expect(field("serviceDuration").value).toBe("");
              await sendRefused();
              await selectTemplate("금액 및 계좌번호");
              await act(async () => {});
              expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).not.toHaveTextContent("10일");
              fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
              await act(async () => {});
              expect(sentRequests()).toHaveLength(0);
            });

            it("can be fixed on the template", async () => {
              await openDirect(WEEKS);
              typeInto("serviceWeeks", "3a");
              await selectTemplate("금액 및 계좌번호");

              await selectTemplate("지점 안내");
              typeInto("serviceWeeks", "3");
              await selectTemplate("금액 및 계좌번호");

              await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
            });

            it("can be fixed with the period chosen on the price message", async () => {
              await openDirect(WEEKS);
              typeInto("serviceWeeks", "3a");
              await selectTemplate("금액 및 계좌번호");

              await choose("서비스 기간 *", "15일");

              await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
            });
          });

          it("leaves other recipients and templates without price fields alone", async () => {
            await openDirect();
            await pick("배보라");

            typeInto("duration", "15");
            await sendRefused();
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            const sent = await send(2);
            expect(sent.map((request) => request.message)).toEqual([
              `오하늘|10|${STORED_AMOUNTS}`,
              "배보라|15|3,100,000/2,300,000/800,000",
            ]);
          });

          it("asks the price table nothing while the period is edited on a template", async () => {
            await openDirect();
            mockUseVoucherPriceInfos.mockClear();

            typeInto("duration", "15");

            expect(mockUseVoucherPriceInfos.mock.calls.every(([type]) => type === "")).toBe(true);
          });

          it("does not hold up a template that has no price field", async () => {
            await openDirect("{{name}}|{{duration}}");

            typeInto("duration", "15");

            const [request] = await send(1);
            expect(request!.message).toBe("오하늘|15");
          });

          describe("a period or type that is known while the other is not", () => {
            it("takes stored amounts off a changed period when the client has no type, and gives them back", async () => {
              mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
              await openDirect();
              expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

              typeInto("duration", "15");

              expect(body().value).toBe(`오하늘|15|${NONE}`);
              await sendRefused();

              typeInto("duration", "10");
              await expectSent("오하늘", `10|${STORED_AMOUNTS}`);
            });

            it("keeps the stored amounts of a client with no type while the period is left as it was", async () => {
              mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
              await openDirect();

              typeInto("duration", "010");

              await expectSent("오하늘", `010|${STORED_AMOUNTS}`);
            });

            it("sends amounts typed for the new period of a client with no type", async () => {
              mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
              await openDirect();
              typeInto("duration", "15");
              typeInto("fullPrice", "3,100,000");
              typeInto("grant", "2,300,000");
              typeInto("actualPrice", "800,000");

              await expectSent("오하늘", "15|3,100,000/2,300,000/800,000");
            });

            it("takes stored amounts off a changed type when the client has no period", async () => {
              mockUseAllClients.mockReturnValue({ data: [{ ...stored10, duration: null }], isLoading: false });
              await openDirect(`{{name}}|{{type}}|${ALL}`);
              const storedType = field("type").value;
              expect(storedType).not.toBe("");

              typeInto("type", "A가-2형");

              expect(body().value).toBe(`오하늘|A가-2형|${NONE}`);
              await sendRefused();
            });
          });

          describe("aliases across templates", () => {
            const OLD_ALIASES = "{{name}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}";
            const NEW_ALIASES = "{{name}}|{{duration}}|{{fullPrice}}/{{grant}}/{{actualPrice}}";
            const openTwo = async () => {
              mockUseBranchTemplates.mockReturnValue([
                { id: "t1", name: "지점 안내", content: OLD_ALIASES },
                { id: "t2", name: "지점 별칭", content: NEW_ALIASES },
              ]);
              await openPrice();
              await selectTemplate("지점 안내");
              await pick("오하늘");
            };

            it("sends the period typed on another template's alias with the amounts typed beside it", async () => {
              await openTwo();
              expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

              await selectTemplate("지점 별칭");
              expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
              typeInto("duration", "15");
              typeInto("fullPrice", "3,100,000");
              typeInto("grant", "2,300,000");
              typeInto("actualPrice", "800,000");
              await selectTemplate("지점 안내");

              await expectSent("오하늘", "15|3,100,000/2,300,000/800,000");
            });

            it("shows a period typed on one alias on the other even before amounts are typed", async () => {
              await openTwo();
              await selectTemplate("지점 별칭");

              typeInto("duration", "15");
              await selectTemplate("지점 안내");

              expect(field("serviceDuration").value).toBe("15");
              expect(body().value).toBe(`오하늘|15|${NONE.replace("fullPrice", "totalPrice").replace("grant", "governmentGrant").replace("actualPrice", "ownPrice")}`);
              await sendRefused();
            });

            it("fills the price fields a template switched to has from what the draft says under their aliases", async () => {
              mockUseBranchTemplates.mockReturnValue([
                { id: "t1", name: "지점 안내", content: "{{name}} 산모님" },
                {
                  id: "t2",
                  name: "지점 별칭",
                  content: "{{voucherType}}|{{serviceDuration}}|{{serviceWeeks}}|{{address}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}",
                },
              ]);
              await openPrice();
              await selectTemplate("지점 안내");
              await pick("오하늘");
              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toContain("오하늘|2주|10|"));

              await selectTemplate("지점 별칭");

              const filled = body().value;
              expect(filled).not.toMatch(/\{\{(voucherType|serviceDuration|serviceWeeks|totalPrice)\}\}/);
              expect(filled).toContain("|10|2|");
              expect(filled).toContain(STORED_AMOUNTS);
            });

            describe("amounts the draft no longer holds", () => {
              const PERIOD_ONLY = "{{name}}|{{duration}}";
              const withAmounts = (client: Client) => {
                mockUseAllClients.mockReturnValue({ data: [client], isLoading: false });
                mockUseBranchTemplates.mockReturnValue([
                  { id: "t1", name: "지점 안내", content: PERIOD_ONLY },
                  { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                ]);
              };
              const ALIAS_AMOUNTS = "{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}";

              it("does not bring the record's amounts back for a link client whose period was changed", async () => {
                withAmounts(stored10);
                mockSearchParams = new URLSearchParams({ clientId: "31" });
                renderPage();
                await selectTemplate("지점 안내");
                await waitFor(() => expect(chip("오하늘")).toBeInTheDocument());
                typeInto("duration", "15");

                await selectTemplate("지점 별칭");

                expect(body().value).not.toContain("2,000,000");
                expect(body().value).not.toContain("1,500,000");
                await sendRefused();
                expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
              });

              it("does not bring the record's total back for a client with only a total when the period was changed", async () => {
                withAmounts({ ...stored10, grant: null, actualPrice: null } as Client);
                await openPrice();
                await selectTemplate("지점 안내");
                await pick("오하늘");
                typeInto("duration", "15");

                await selectTemplate("지점 별칭");

                expect(body().value).not.toContain("2,000,000");
                await sendRefused();
                expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
              });

              // The test above starts on a template with no price field, so the record's total never
              // came into the draft and there was nothing to go stale. The total reaches the draft
              // only when the first template has a field for it.
              describe("a client with only a total, on a template that has the total field", () => {
                const WITH_TOTAL = "{{name}}|{{duration}}|{{fullPrice}}";
                const ONLY_TOTAL = { ...stored10, grant: null, actualPrice: null } as Client;
                const openWithTotal = async () => {
                  withAmounts(ONLY_TOTAL);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: WITH_TOTAL },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                    { id: "t3", name: "지점 전체", content: `{{name}}|{{duration}}|${ALL}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  await pick("오하늘");
                  expect(body().value).toBe("오하늘|10|2,000,000");
                };

                it("takes the total off a changed period and refuses to send it beside the new one", async () => {
                  await openWithTotal();

                  typeInto("duration", "15");

                  expect(body().value).toBe("오하늘|15|{{fullPrice}}");
                  expect(field("fullPrice").value).toBe("");
                  await sendRefused();
                });

                it("does not send the old total when the other two are filled on the template it started on", async () => {
                  await openWithTotal();
                  await selectTemplate("지점 전체");
                  typeInto("duration", "15");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");

                  expect(body().value).toBe("오하늘|15|{{fullPrice}}/2,300,000/800,000");
                  await sendRefused();
                  expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
                });

                it("does not send the old total after switching to a template with the total's alias", async () => {
                  await openWithTotal();
                  typeInto("duration", "15");

                  await selectTemplate("지점 별칭");

                  expect(body().value).not.toContain("2,000,000");
                  await sendRefused();
                  expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
                });

                it("does not send the old total when the other two are filled after switching to the alias template", async () => {
                  await openWithTotal();
                  typeInto("duration", "15");
                  await selectTemplate("지점 별칭");
                  typeInto("governmentGrant", "2,300,000");
                  typeInto("ownPrice", "800,000");

                  expect(body().value).not.toContain("2,000,000");
                  await sendRefused();
                  expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
                });

                it("sends the total again once the period is back to the one it was stored for", async () => {
                  await openWithTotal();
                  typeInto("duration", "15");
                  typeInto("duration", "10");

                  expect(body().value).toBe("오하늘|10|2,000,000");
                  await selectTemplate("지점 별칭");
                  expect(body().value).toBe("오하늘|10|2,000,000/{{governmentGrant}}/{{ownPrice}}");
                });
              });

              // The client's record comes first: amounts typed before she was picked, for another type
              // or period than hers, go, whatever they are called, and none comes back with her own.
              describe("a client picked over amounts typed before for another period", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const ONLY_TOTAL = { ...stored10, grant: null, actualPrice: null } as Client;
                const typeBefore = async (client: Client, content = WITH_ALL, period = "15") => {
                  withAmounts(client);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", period);
                  if (period === "15") {
                    typeInto("grant", "2,300,000");
                    typeInto("actualPrice", "800,000");
                  } else {
                    typeInto("grant", "1,500,000");
                    typeInto("actualPrice", "500,000");
                  }
                  await pick(client.name);
                };
                const sentText = () => JSON.stringify(sentRequests());

                it("drops the other period's amounts and keeps her period and total, and does not send them", async () => {
                  await typeBefore(ONLY_TOTAL);

                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  expect(field("grant").value).toBe("");
                  expect(field("actualPrice").value).toBe("");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");
                  expect(sentText()).not.toContain("800,000");
                });

                it("drops them under every name the template gave them", async () => {
                  withAmounts(ONLY_TOTAL);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                    { id: "t2", name: "지점 전체", content: WITH_ALL },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("serviceDuration", "15");
                  typeInto("totalPrice", "3,100,000");
                  typeInto("governmentGrant", "2,300,000");
                  typeInto("ownPrice", "800,000");
                  await pick("오하늘");

                  expect(body().value).toBe("오하늘|10|2,000,000/{{governmentGrant}}/{{ownPrice}}");
                  await selectTemplate("지점 전체");
                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  await sendRefused();
                  expect(sentText()).not.toContain("3,100,000");
                });

                it("does not mix the periods after the price message and a return to her period", async () => {
                  await typeBefore(ONLY_TOTAL);
                  typeInto("duration", "15");

                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
                  await selectTemplate("지점 안내");
                  typeInto("duration", "10");

                  expect(body().value).not.toContain("2,300,000");
                  expect(body().value).not.toContain("800,000");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");

                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                });

                it("prices her from the table of her own period on the price message", async () => {
                  await typeBefore(ONLY_TOTAL);

                  await selectTemplate("금액 및 계좌번호");

                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                });

                it("takes the other period's amounts off a client with none stored, and the table gives hers", async () => {
                  await typeBefore(open15, WITH_ALL, "10");
                  expect(body().value).toBe("조아라|15|{{fullPrice}}/{{grant}}/{{actualPrice}}");
                  await sendRefused();

                  await selectTemplate("금액 및 계좌번호");

                  await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
                });

                it("keeps what does not conflict: amounts for her own period and other fields", async () => {
                  await typeBefore(ONLY_TOTAL, WITH_ALL, "10");

                  await expectSent("오하늘", `10|${STORED_AMOUNTS}`);
                });

                it("keeps amounts typed before for a period she has not, when she has none to conflict", async () => {
                  withAmounts({ ...stored10, duration: null, grant: null, actualPrice: null } as Client);
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");
                  await pick("오하늘");

                  expect(field("duration").value).toBe("15");
                  expect(field("grant").value).toBe("2,300,000");
                });

                it("leaves the next recipient with her own record only", async () => {
                  mockUseAllClients.mockReturnValue({ data: [ONLY_TOTAL, second10], isLoading: false });
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");
                  await pick("오하늘");
                  await pick("배보라");

                  expect(body().value).toBe(`배보라|10|${STORED_AMOUNTS}`);
                  const select = (name: string) => fireEvent.click(
                    screen.getByRole("button", { name: new RegExp(`^${name}( ?, 입력 필요)?$`) }),
                  );
                  select("오하늘");
                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  select("배보라");
                  expect(body().value).toBe(`배보라|10|${STORED_AMOUNTS}`);
                });
              });

              // The same, with the amounts typed before the period: nothing depends on the order.
              describe("a client picked over amounts typed before the period they are for", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const ONLY_TOTAL = { ...stored10, grant: null, actualPrice: null } as Client;
                const sentText = () => JSON.stringify(sentRequests());
                const amountsFirst = async (client: Client, period: string, amounts: [string, string]) => {
                  withAmounts(client);
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("grant", amounts[0]);
                  typeInto("actualPrice", amounts[1]);
                  typeInto("duration", period);
                  await pick(client.name);
                };

                it("drops amounts typed before another period and does not send them beside her total", async () => {
                  await amountsFirst(ONLY_TOTAL, "15", ["2,300,000", "800,000"]);

                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  expect(field("grant").value).toBe("");
                  expect(field("actualPrice").value).toBe("");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");
                  expect(sentText()).not.toContain("800,000");
                });

                it("does not bring them back for her period after the price message", async () => {
                  await amountsFirst(ONLY_TOTAL, "15", ["2,300,000", "800,000"]);

                  typeInto("duration", "15");
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
                  await selectTemplate("지점 안내");
                  typeInto("duration", "10");

                  expect(body().value).not.toContain("2,300,000");
                  expect(body().value).not.toContain("800,000");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");
                });

                it("keeps amounts typed before her own period and sends them with her total", async () => {
                  await amountsFirst(ONLY_TOTAL, "10", ["1,500,000", "500,000"]);

                  await expectSent("오하늘", `10|${STORED_AMOUNTS}`);
                });

                it("takes them off again when the period is then changed away from hers", async () => {
                  await amountsFirst(ONLY_TOTAL, "10", ["1,500,000", "500,000"]);
                  typeInto("duration", "15");

                  expect(body().value).toBe(`오하늘|15|${NONE}`);
                  await sendRefused();
                });

                it("follows a period that is typed before the amounts the same way", async () => {
                  withAmounts(ONLY_TOTAL);
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");
                  await pick("오하늘");

                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");
                });
              });

              // The period is typed one key at a time, as on the phone: "1" is on the way to "10"
              // and is not the period the amounts typed before it are for.
              describe("a period typed one key at a time beside amounts typed before it", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const ONLY_TOTAL = { ...stored10, grant: null, actualPrice: null } as Client;
                const sentText = () => JSON.stringify(sentRequests());
                const open = async (client: Client) => {
                  withAmounts(client);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: WITH_ALL },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                };
                const typeAmounts = async (user: ReturnType<typeof typist>) => {
                  await user.type(field("grant"), "1,500,000");
                  await user.type(field("actualPrice"), "500,000");
                };

                it("keeps the amounts of the period she is picked for when it is typed as 1 and then 0", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);

                  await user.type(field("duration"), "10");
                  expect(field("grant").value).toBe("1,500,000");
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("keeps them when the period is finished by leaving its field before she is picked", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);

                  await user.type(field("duration"), "10");
                  await user.tab();
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("keeps a grant typed alone, bound to no period, for the period typed after it", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await user.type(field("grant"), "1,500,000");

                  await user.type(field("duration"), "10");
                  await user.type(field("actualPrice"), "500,000");
                  expect(field("grant").value).toBe("1,500,000");
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("keeps them when the period is typed as weeks, one key at a time", async () => {
                  const user = typist();
                  withAmounts(ONLY_TOTAL);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: `{{name}}|{{weeks}}|{{duration}}|${ALL}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  await typeAmounts(user);

                  await user.type(field("weeks"), "2");
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                });

                it("does not take them off while a period they were typed before is retyped over", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);
                  await user.type(field("duration"), "10");
                  await user.tab();

                  await user.clear(field("duration"));
                  await user.type(field("duration"), "10");
                  await user.tab();
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("gives the same period's amounts back after a key that is not a period and a key deleted", async () => {
                  const user = typist();
                  await open(stored10);
                  await pick("오하늘");
                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

                  await user.type(field("duration"), "x");
                  await user.type(field("duration"), "{Backspace}");
                  await user.type(field("duration"), "{Backspace}");
                  await user.type(field("duration"), "0");
                  await user.tab();

                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("takes them off a period finished as another one than hers and does not send them", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);

                  await user.type(field("duration"), "15");
                  await pick("오하늘");

                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  await sendRefused();
                  expect(sentText()).not.toContain("1,500,000");
                });

                it("binds them to the period when another template is chosen before her pick", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);
                  await user.type(field("duration"), "10");

                  await selectTemplate("지점 별칭");
                  await pick("오하늘");
                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  await selectTemplate("지점 안내");
                  await user.clear(field("duration"));
                  await user.type(field("duration"), "15");
                  await user.tab();

                  expect(body().value).toBe(`오하늘|15|${NONE}`);
                  await sendRefused();
                });

                it("sends them when the send is pressed with the period still in its field", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await user.type(field("fullPrice"), "2,000,000");
                  await typeAmounts(user);
                  await pick("오하늘");
                  await user.clear(field("duration"));
                  await user.type(field("duration"), "10");

                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                // The box that has the focus keeps what is typed in it to itself: nothing of the
                // draft, the preview or the other fields moves until the box is left.
                describe("a period typed in the box that has the focus", () => {
                  const WITH_WEEKS = `{{name}}|{{weeks}}|{{duration}}|${ALL}`;
                  const openRecord = async () => {
                    await open(stored10);
                    await pick("오하늘");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  };
                  const sendAndSettle = async () => {
                    mockApiPost.mockImplementation((_url: string, payload: { receiver: string; idempotencyKey: string }) =>
                      Promise.resolve(validSmsResponse(payload.receiver)));
                    await act(async () => {});
                  };

                  it("keeps every amount and the text while her 10 days are cleared and typed again as 1 and 0", async () => {
                    const user = typist();
                    await openRecord();

                    await user.clear(field("duration"));
                    expect(field("duration").value).toBe("");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    await user.type(field("duration"), "1");
                    expect(field("duration").value).toBe("1");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    expect(field("grant").value).toBe("1,500,000");
                    await user.type(field("duration"), "0");
                    expect(field("duration").value).toBe("10");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    await user.tab();

                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    expect(field("fullPrice").value).toBe("2,000,000");
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  });

                  it("leaves the weeks and the text alone while the period is typed, and follows it when it is left", async () => {
                    const user = typist();
                    withAmounts(stored10);
                    mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_WEEKS }]);
                    await openPrice();
                    await selectTemplate("지점 안내");
                    await pick("오하늘");
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "1");
                    expect(field("weeks").value).toBe("2");
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                    await user.type(field("duration"), "5");
                    expect(field("weeks").value).toBe("2");
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                    await user.tab();

                    expect(field("duration").value).toBe("15");
                    expect(field("weeks").value).toBe("3");
                    expect(body().value).toBe(`오하늘|3|15|${NONE}`);
                    await sendRefused();
                  });

                  it("does the same for the weeks box, whose period follows when it is left", async () => {
                    const user = typist();
                    withAmounts(stored10);
                    mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_WEEKS }]);
                    await openPrice();
                    await selectTemplate("지점 안내");
                    await pick("오하늘");

                    await user.clear(field("weeks"));
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                    expect(field("duration").value).toBe("10");
                    await user.type(field("weeks"), "3");
                    expect(field("duration").value).toBe("10");
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                    await user.tab();

                    expect(field("duration").value).toBe("15");
                    expect(body().value).toBe(`오하늘|3|15|${NONE}`);
                    await sendRefused();
                  });

                  it("keeps a hand edit of the text when the box is left where it started", async () => {
                    const user = typist();
                    await openRecord();
                    fireEvent.change(body(), { target: { value: "직접 쓴 안내" } });

                    await user.click(field("duration"));
                    await user.keyboard("{End}{Backspace}{Backspace}1");
                    await user.keyboard("0");
                    await user.tab();

                    expect(body().value).toBe("직접 쓴 안내");
                  });

                  it("takes the amounts off when another period is left, and gives them back when hers is typed again", async () => {
                    const user = typist();
                    await openRecord();

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "15");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    await user.tab();
                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    expect(field("grant").value).toBe("");

                    await user.clear(field("duration"));
                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    await user.type(field("duration"), "10");
                    await user.tab();

                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  });

                  it("finishes the period when another template is chosen from the box", async () => {
                    const user = typist();
                    await openRecord();

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "15");
                    await selectTemplate("지점 별칭");
                    await selectTemplate("지점 안내");

                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    await sendRefused();
                  });

                  it("sends what the period left by Enter makes of the amounts, never the ones before it", async () => {
                    const user = typist();
                    await openRecord();
                    await sendAndSettle();

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "15{Enter}");
                    await act(async () => {});

                    expect(sentRequests()).toHaveLength(0);
                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    expect(JSON.stringify(sentRequests())).not.toContain("1,500,000");
                  });

                  it("sends once, with her amounts, when Enter leaves the period where it was", async () => {
                    const user = typist();
                    await openRecord();
                    await sendAndSettle();

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "10{Enter}");
                    await waitFor(() => expect(sentRequests()).toHaveLength(1));
                    await act(async () => {});

                    expect(sentRequests()).toHaveLength(1);
                    expect(sentRequests()[0]!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  });

                  it("still takes a change made with no focus on the box at once", async () => {
                    await openRecord();

                    fireEvent.change(field("duration"), { target: { value: "15" } });

                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    expect(field("duration").value).toBe("15");
                  });
                });
              });

              describe("amounts held for a period she returns to", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const openAll = async () => {
                  withAmounts(stored10);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: WITH_ALL },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  await pick("오하늘");
                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS_ALL}`);
                };
                const STORED_AMOUNTS_ALL = "2,000,000/1,500,000/500,000";

                it("gives back to an alias typed later too, so it is not blank and is sent", async () => {
                  await openAll();
                  typeInto("duration", "15");
                  await selectTemplate("지점 별칭");
                  typeInto("totalPrice", "3,100,000");
                  typeInto("governmentGrant", "2,300,000");
                  typeInto("ownPrice", "800,000");

                  typeInto("serviceDuration", "10");

                  expect(field("totalPrice").value).toBe("2,000,000");
                  expect(field("governmentGrant").value).toBe("1,500,000");
                  expect(field("ownPrice").value).toBe("500,000");
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS_ALL}`);
                  expect(JSON.stringify(request)).not.toContain("3,100,000");
                });

                it("gives back to an alias that was emptied, and to the template it was held on", async () => {
                  await openAll();
                  typeInto("duration", "15");
                  await selectTemplate("지점 별칭");
                  typeInto("totalPrice", "3,100,000");
                  typeInto("totalPrice", "");
                  typeInto("serviceDuration", "10");

                  expect(field("totalPrice").value).toBe("2,000,000");
                  await selectTemplate("지점 안내");
                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS_ALL}`);
                  expect(field("fullPrice").value).toBe("2,000,000");
                });

                it("does not give back what another period typed on an alias that was not held", async () => {
                  await openAll();
                  typeInto("duration", "15");
                  await selectTemplate("지점 별칭");
                  typeInto("totalPrice", "3,100,000");
                  typeInto("governmentGrant", "2,300,000");
                  typeInto("ownPrice", "800,000");

                  typeInto("serviceDuration", "10");
                  await selectTemplate("지점 안내");

                  expect(body().value).not.toContain("3,100,000");
                  expect(body().value).not.toContain("2,300,000");
                });
              });

              // A pick keeps what does not conflict with her record, and what it keeps stays tied to
              // the type and period it was typed for, also when her record has no amounts to give.
              describe("amounts typed before a client who has none stored", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const TYPED_15 = "3,100,000/2,300,000/800,000";
                const sentText = () => JSON.stringify(sentRequests());
                const typeFor15 = async () => {
                  withAmounts(open15);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: WITH_ALL },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  typeInto("fullPrice", "3,100,000");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");
                  await pick("조아라");
                  expect(body().value).toBe(`조아라|15|${TYPED_15}`);
                };
                const sendRefusedHere = async () => {
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                };

                it("takes them off a changed period and does not send them for the new one", async () => {
                  await typeFor15();

                  typeInto("duration", "10");

                  expect(body().value).toBe(`조아라|10|${ALL}`);
                  await sendRefusedHere();
                  expect(sentText()).not.toContain("3,100,000");
                });

                it("takes them off a changed period under another template's names too", async () => {
                  await typeFor15();
                  typeInto("duration", "10");

                  await selectTemplate("지점 별칭");

                  expect(body().value).not.toContain("3,100,000");
                  expect(body().value).not.toContain("2,300,000");
                  await sendRefusedHere();
                  expect(sentText()).not.toContain("3,100,000");
                });

                it("gives them back, and sends them, when the period returns to the one they were typed for", async () => {
                  await typeFor15();
                  typeInto("duration", "10");

                  typeInto("duration", "15");

                  expect(body().value).toBe(`조아라|15|${TYPED_15}`);
                  const [request] = await send(1);
                  expect(request!.message).toBe(`조아라|15|${TYPED_15}`);
                });
              });

              // Whatever of a client's record is stored comes with her when she is picked, also an
              // amount alone and one the template she is picked on has no field for.
              describe("a stored amount the template she is picked on does not show", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const sentText = () => JSON.stringify(sentRequests());
                const openOn = async (client: Client) => {
                  mockUseAllClients.mockReturnValue({ data: [client], isLoading: false });
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: "{{name}}|{{duration}}" },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                    { id: "t3", name: "지점 전체", content: WITH_ALL },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  await pick(client.name);
                  expect(body().value).toBe("오하늘|10");
                };

                it.each([
                  ["total", { fullPrice: "2,000,000" }, "2,000,000/{{grant}}/{{actualPrice}}"],
                  ["grant", { grant: "1,500,000" }, "{{fullPrice}}/1,500,000/{{actualPrice}}"],
                  ["own price", { actualPrice: "500,000" }, "{{fullPrice}}/{{grant}}/500,000"],
                ] as const)("keeps her %s for the template that has its field", async (_label, stored, slots) => {
                  await openOn({ ...stored10, fullPrice: null, grant: null, actualPrice: null, ...stored } as Client);

                  await selectTemplate("지점 전체");

                  expect(body().value).toBe(`오하늘|10|${slots}`);
                });

                it("keeps it under the names of a template with other names for the price fields", async () => {
                  await openOn({ ...stored10, grant: null, actualPrice: null } as Client);

                  await selectTemplate("지점 별칭");

                  expect(body().value).toBe("오하늘|10|2,000,000/{{governmentGrant}}/{{ownPrice}}");
                });

                it("sends it with the other two typed on that template", async () => {
                  await openOn({ ...stored10, grant: null, actualPrice: null } as Client);
                  await selectTemplate("지점 전체");

                  typeInto("grant", "1,500,000");
                  typeInto("actualPrice", "500,000");

                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("takes it off a changed period and does not send it for the new one", async () => {
                  await openOn({ ...stored10, grant: null, actualPrice: null } as Client);

                  typeInto("duration", "15");
                  await selectTemplate("지점 전체");

                  expect(body().value).toBe(`오하늘|15|${ALL}`);
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                  expect(sentText()).not.toContain("2,000,000");
                });
              });

              // Amounts the price table gave belong to its year. The year follows the service dates
              // and the years the price list holds, which can answer after the amounts were taken.
              describe("table amounts of another year", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const sentText = () => JSON.stringify(sentRequests());
                const totalNext = priced({
                  id: 41, name: "오여름", phone: "01041410000", duration: 10, fullPrice: "2,000,000",
                });
                const withBranch = () => {
                  mockUseAllClients.mockReturnValue({ data: [totalNext, noneStored, endOnly], isLoading: false });
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                };
                const refuseSend = async () => {
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                };
                const yearsMoveTo = (years: number[]) => {
                  mockUseVoucherYears.mockReturnValue({ data: years });
                  answerArrives();
                };

                it("are not sent beside the total of a client of another year picked on the quote", async () => {
                  withBranch();
                  await openPrice();
                  await chooseYear(NOW);
                  await chooseVoucher();
                  await waitFor(() => expect(body().value).toContain(AMOUNTS[NOW]));
                  await selectTemplate("지점 안내");

                  await pick("오여름");

                  expect(body().value).toBe("오여름|10|2,000,000/{{grant}}/{{actualPrice}}");
                  await refuseSend();
                  expect(sentText()).not.toContain("1,734,000");
                  expect(sentText()).not.toContain("462,000");
                });

                it("stay for a client of the same year", async () => {
                  withBranch();
                  await openPrice();
                  await chooseYear(NEXT);
                  await chooseVoucher();
                  await waitFor(() => expect(body().value).toContain(AMOUNTS[NEXT]));
                  await selectTemplate("지점 안내");

                  await pick("오여름");

                  expect(body().value).toBe(`오여름|10|2,000,000/${AMOUNTS[NEXT]!.split("/").slice(1).join("/")}`);
                });

                it("are not brought back for the period she returns to once the years answered with another year", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  expect(body().value).toBe(`한봄|2주|10|${AMOUNTS[NEXT]}`);
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe("한봄|3주|15|3,000,000/2,200,000/800,000"));
                  yearsMoveTo([LAST, NOW]);
                  await waitFor(() => expect(body().value).toBe("한봄|3주|15|2,848,000/2,114,000/734,000"));
                  await selectTemplate("지점 안내");

                  typeInto("duration", "10");

                  expect(body().value).toBe(`한봄|10|${ALL}`);
                  await refuseSend();
                  expect(sentText()).not.toContain("2,300,000");
                });

                it("are not sent on a template the table does not refill once the years moved the year", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");
                  expect(body().value).toBe(`한봄|10|${AMOUNTS[NEXT]}`);

                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  expect(sentText()).not.toContain("2,300,000");
                });

                it("are not sent for a recipient who is not shown once the years moved her year", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await pick("문하늘");
                  await chooseYear(NOW);
                  await chooseVoucher();
                  await selectTemplate("지점 안내");

                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  expect(sentText()).not.toContain("2,300,000");
                });

                it("are still not sent after one of them was edited by hand", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");
                  typeInto("grant", "1,000,000");

                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  expect(sentText()).not.toContain("1,000,000");
                });

                it("are sent once every one of them was replaced by hand for the year now", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");
                  yearsMoveTo([LAST, NOW]);

                  typeInto("fullPrice", "2,250,000");
                  typeInto("grant", "1,750,000");
                  await refuseSend();
                  typeInto("actualPrice", "450,000");

                  const [request] = await send(1);
                  expect(request!.message).toBe("한봄|10|2,250,000/1,750,000/450,000");
                });

                it("know by themselves which one is the table's, also after a period away and back", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");
                  typeInto("grant", "1,000,000");
                  typeInto("duration", "15");
                  typeInto("duration", "10");
                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  typeInto("fullPrice", "2,250,000");
                  await refuseSend();
                  typeInto("actualPrice", "450,000");

                  const [request] = await send(1);
                  expect(request!.message).toBe("한봄|10|2,250,000/1,000,000/450,000");
                });

                it("leave a stored total out of the table's year when she is picked over them", async () => {
                  withBranch();
                  await openPrice();
                  await chooseYear(NEXT);
                  await chooseVoucher();
                  await waitFor(() => expect(body().value).toContain(AMOUNTS[NEXT]));
                  await selectTemplate("지점 안내");
                  await pick("오여름");
                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  typeInto("grant", "1,750,000");
                  typeInto("actualPrice", "450,000");

                  const [request] = await send(1);
                  expect(request!.message).toBe("오여름|10|2,000,000/1,750,000/450,000");
                });

                describe("while the duplicate check is made", () => {
                  const startSend = async (checks = 1) => {
                    const resolvers: ((value: unknown) => void)[] = [];
                    for (let index = 0; index < checks; index += 1) {
                      mockDuplicateCheck.mockImplementationOnce(() => new Promise((resolve) => { resolvers.push(resolve); }));
                    }
                    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                    await waitFor(() => expect(resolvers).toHaveLength(checks));
                    return (matchIds: number[]) => act(async () => {
                      resolvers.forEach((resolve) => resolve({ data: {
                        checkedAt: "2026-11-06T00:00:00.000Z", matchIds, latestSentAt: null, payloadHash: "hash-current",
                      } }));
                    });
                  };

                  it("does not send the old year's amounts when the year moves before the check is back", async () => {
                    withBranch();
                    await openPrice();
                    await pick("한봄");
                    await selectTemplate("지점 안내");
                    const answer = await startSend();

                    yearsMoveTo([LAST, NOW]);
                    await answer([]);

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                    expect(sentText()).not.toContain("2,300,000");
                    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
                  });

                  it("does not send them for a recipient who is not shown either", async () => {
                    withBranch();
                    await openPrice();
                    await pick("한봄");
                    await pick("문하늘");
                    await chooseYear(NOW);
                    await chooseVoucher();
                    await selectTemplate("지점 안내");
                    const answer = await startSend(2);

                    yearsMoveTo([LAST, NOW]);
                    await answer([]);

                    expect(sentRequests()).toHaveLength(0);
                    expect(sentText()).not.toContain("2,300,000");
                  });

                  it("closes the confirmation and sends nothing when the year moves while it is open", async () => {
                    withBranch();
                    await openPrice();
                    await pick("한봄");
                    await selectTemplate("지점 안내");
                    const answer = await startSend();
                    await answer([91]);
                    expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");

                    yearsMoveTo([LAST, NOW]);

                    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
                    expect(sentRequests()).toHaveLength(0);
                    expect(sentText()).not.toContain("2,300,000");
                  });

                  it("sends after the check when the year did not move", async () => {
                    withBranch();
                    await openPrice();
                    await pick("한봄");
                    await selectTemplate("지점 안내");
                    mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                      Promise.resolve(validSmsResponse(payload.receiver)));
                    const answer = await startSend();

                    await answer([]);

                    await waitFor(() => expect(sentRequests()).toHaveLength(1));
                    expect(sentRequests()[0]!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                  });
                });

                describe("while the send waits for the connection", () => {
                  const RECHECK = "견적이 바뀌어 대기 중이던 발송을 취소했어요. 금액과 내용을 다시 확인한 뒤 다시 발송해 주세요.";
                  const queryClient = new QueryClient({
                    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
                  });
                  let mounted: ReturnType<typeof render>;
                  const sameClient = () => mounted.rerender(
                    <QueryClientProvider client={queryClient}>
                      <NewMessagePage />
                    </QueryClientProvider>,
                  );
                  const yearsMove = (years: number[]) => {
                    mockUseVoucherYears.mockReturnValue({ data: years });
                    sameClient();
                  };
                  const sendButton = () => screen.getByRole("button", { name: "즉시 발송" });
                  const open = async () => {
                    withBranch();
                    mounted = render(
                      <QueryClientProvider client={queryClient}>
                        <NewMessagePage />
                      </QueryClientProvider>,
                    );
                    await selectTemplate("금액 및 계좌번호");
                    await pick("한봄");
                    await selectTemplate("지점 안내");
                    mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                      Promise.resolve(validSmsResponse(payload.receiver)));
                  };
                  // The duplicate check is answered, then the connection goes: the send waits for it.
                  const queueSend = async () => {
                    act(() => onlineManager.setOnline(false));
                    fireEvent.click(sendButton());
                    await waitFor(() => expect(sendButton()).toBeDisabled());
                    await act(async () => {});
                    expect(sentRequests()).toHaveLength(0);
                  };
                  const reconnect = async () => {
                    await act(async () => { onlineManager.setOnline(true); });
                    await act(async () => {});
                  };
                  const correctAmounts = () => {
                    typeInto("fullPrice", "2,250,000");
                    typeInto("grant", "1,750,000");
                    typeInto("actualPrice", "450,000");
                  };
                  // The branch template as the server has it now: its settled text, not what is typed.
                  const refreshTemplate = (content: string) => {
                    mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content }]);
                    sameClient();
                  };
                  const CHANGED_BODY = `{{name}} 님|{{duration}}|${ALL}`;

                  afterEach(() => {
                    act(() => onlineManager.setOnline(true));
                    queryClient.clear();
                  });

                  it("sends the quote that was captured when nothing changed", async () => {
                    await open();
                    await queueSend();

                    await reconnect();

                    await waitFor(() => expect(sentRequests()).toHaveLength(1));
                    expect(sentRequests()[0]!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                  });

                  it("does not send the old year's amounts after all three were corrected by hand", async () => {
                    await open();
                    await queueSend();

                    yearsMove([LAST, NOW]);
                    correctAmounts();
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    expect(sendButton()).toBeEnabled();
                    expect(body().value).toBe("한봄|10|2,250,000/1,750,000/450,000");
                    expect(sentText()).not.toContain("2,300,000");

                    const [request] = await send(1);
                    expect(request!.message).toBe("한봄|10|2,250,000/1,750,000/450,000");
                    expect(sentRequests()).toHaveLength(1);
                  });

                  it("does not send it when only the price year moved and the text was retyped as it was", async () => {
                    await open();
                    await queueSend();

                    yearsMove([LAST, NOW]);
                    typeInto("fullPrice", "2,300,000");
                    typeInto("grant", "1,800,000");
                    typeInto("actualPrice", "500,000");
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    expect(sendButton()).toBeEnabled();
                  });

                  it("does not send it after one amount was edited while the connection was away", async () => {
                    await open();
                    await queueSend();

                    typeInto("grant", "1,700,000");
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    expect(body().value).toBe(`한봄|10|2,300,000/1,700,000/500,000`);
                  });

                  it("does not send it to a recipient added while the connection was away", async () => {
                    await open();
                    await queueSend();

                    await pick("문하늘");
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.getByText(RECHECK)).toBeInTheDocument();
                  });

                  it("does not send after a confirmed duplicate when the year moves while it waits", async () => {
                    await open();
                    mockDuplicateCheck.mockResolvedValueOnce({ data: {
                      checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current",
                    } });
                    fireEvent.click(sendButton());
                    expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");
                    act(() => onlineManager.setOnline(false));
                    fireEvent.click(screen.getByRole("button", { name: "확인 후 발송" }));
                    await waitFor(() => expect(sendButton()).toBeDisabled());

                    yearsMove([LAST, NOW]);
                    correctAmounts();
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(sentText()).not.toContain("2,300,000");
                    expect(sendButton()).toBeEnabled();
                  });

                  describe("a duplicate check that is out", () => {
                    const NO_MATCH = { data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current" } };
                    const FOUND = { data: { checkedAt: "2026-11-06T00:01:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-fresh" } };
                    const CONFLICT = { response: { status: 409, data: { code: "REQUEST_CONFLICT", ...FOUND.data } } };
                    const disconnect = () => act(() => onlineManager.setOnline(false));
                    const pendingCheck = () => {
                      const answer: { resolve: (value: unknown) => void; reject: (error: unknown) => void } = {
                        resolve: () => {}, reject: () => {},
                      };
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve, reject) => {
                        answer.resolve = resolve; answer.reject = reject;
                      }));
                      return answer;
                    };
                    const duplicateChecks = () => mockDuplicateCheck.mock.calls.length;
                    const successOf = () => screen.queryByText("메시지 발송 요청이 접수되었습니다.");

                    // The year in effect changes and comes back, with the text as it was: nothing the
                    // duplicate check says afterwards belongs to the quote that was asked about.
                    it.each(["success", "failure"] as const)(
                      "does not send from the answer (%s) of a check when the price year moved away and came back before it",
                      async (kind) => {
                        await open();
                        correctAmounts();
                        const original = body().value;
                        const check = pendingCheck();
                        fireEvent.click(sendButton());
                        await waitFor(() => expect(duplicateChecks()).toBe(1));

                        disconnect();
                        yearsMove([LAST, NOW]);
                        yearsMove([LAST, NOW, NEXT]);
                        expect(body().value).toBe(original);
                        await reconnect();

                        expect(screen.getByText(RECHECK)).toBeInTheDocument();
                        expect(sendButton()).toBeEnabled();
                        await act(async () => {
                          if (kind === "success") check.resolve(NO_MATCH);
                          else check.reject(new Error("network down"));
                        });

                        expect(sentRequests()).toHaveLength(0);
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(screen.getByText(RECHECK)).toBeInTheDocument();
                        expect(sendButton()).toBeEnabled();
                        expect(duplicateChecks()).toBe(1);
                      },
                    );

                    it("sends the same quote on a new attempt after the year came back, and the old check cannot hold or free it", async () => {
                      await open();
                      correctAmounts();
                      const original = body().value;
                      const old = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(1));
                      yearsMove([LAST, NOW]);
                      yearsMove([LAST, NOW, NEXT]);
                      expect(sendButton()).toBeEnabled();

                      const fresh = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(2));
                      expect(sendButton()).toBeDisabled();
                      await act(async () => { old.resolve(NO_MATCH); });
                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeDisabled();
                      await act(async () => { fresh.resolve(NO_MATCH); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(original);
                    });

                    it("does not take a check back for a year that did not change", async () => {
                      await open();
                      const check = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(1));

                      yearsMove([LAST, NOW, NEXT]);
                      await act(async () => { check.resolve(NO_MATCH); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    // The price year is not a period: a change of it is finished the moment it happens, also
                    // while a period box has the focus, and putting it back later does not bring the check back.
                    it.each(["success", "failure"] as const)(
                      "gives a check up for good when the price year moves and comes back while a period box has the focus (%s)",
                      async (kind) => {
                        const user = typist();
                        await open();
                        correctAmounts();
                        const original = body().value;
                        const check = pendingCheck();
                        fireEvent.click(sendButton());
                        await waitFor(() => expect(duplicateChecks()).toBe(1));

                        disconnect();
                        await user.clear(field("duration"));
                        await user.type(field("duration"), "10");
                        yearsMove([LAST, NOW]);
                        // At once, with the box still holding the focus and nothing of it committed.
                        await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                        expect(sendButton()).toBeEnabled();
                        expect(field("duration")).toHaveFocus();
                        yearsMove([LAST, NOW, NEXT]);
                        await user.tab();
                        await act(async () => {});
                        expect(body().value).toBe(original);
                        await reconnect();
                        await act(async () => {
                          if (kind === "success") check.resolve(NO_MATCH);
                          else check.reject(new Error("network down"));
                        });

                        expect(sentRequests()).toHaveLength(0);
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(screen.getByText(RECHECK)).toBeInTheDocument();
                        expect(sendButton()).toBeEnabled();
                        expect(duplicateChecks()).toBe(1);
                      },
                    );

                    // The settled template text is part of the quote that was asked about: it changing is
                    // finished the moment it happens, also with a period box in focus, and putting it back
                    // does not bring the check back. Only what is typed in the box is not committed.
                    it.each(["success", "failure"] as const)(
                      "gives a check up for good when the template text changes and comes back while a period box has the focus (%s)",
                      async (kind) => {
                        const user = typist();
                        await open();
                        const original = body().value;
                        const check = pendingCheck();
                        fireEvent.click(sendButton());
                        await waitFor(() => expect(duplicateChecks()).toBe(1));

                        disconnect();
                        await user.clear(field("duration"));
                        await user.type(field("duration"), "10");
                        refreshTemplate(CHANGED_BODY);
                        await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                        expect(body().value).not.toBe(original);
                        expect(field("duration")).toHaveFocus();
                        refreshTemplate(WITH_ALL);
                        await user.tab();
                        await act(async () => {});
                        expect(body().value).toBe(original);
                        await reconnect();
                        await act(async () => {
                          if (kind === "success") check.resolve(NO_MATCH);
                          else check.reject(new Error("network down"));
                        });

                        expect(sentRequests()).toHaveLength(0);
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(screen.getByText(RECHECK)).toBeInTheDocument();
                        expect(sendButton()).toBeEnabled();
                        expect(duplicateChecks()).toBe(1);
                      },
                    );

                    it("keeps a check that is out when the template is refreshed with the same text while a period box has the focus", async () => {
                      const user = typist();
                      await open();
                      const original = body().value;
                      const check = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(1));

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "10");
                      refreshTemplate(WITH_ALL);
                      await user.tab();
                      await act(async () => { check.resolve(NO_MATCH); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(original);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    it("gives the recheck after a 409 up for good when the template text changes and comes back while a period box has the focus", async () => {
                      const recheck = await startRecheck();
                      const user = typist();
                      const original = body().value;

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "10");
                      refreshTemplate(CHANGED_BODY);
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      refreshTemplate(WITH_ALL);
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(original);
                      await act(async () => { recheck.resolve(FOUND); });

                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(1);
                      expect(sendButton()).toBeEnabled();
                    });

                    it("keeps a check that is out while a period box has the focus and the year did not move", async () => {
                      const user = typist();
                      await open();
                      const original = body().value;
                      const check = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(1));

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => { check.resolve(NO_MATCH); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(original);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    // The send that got a 409 starts the check again by itself.
                    const startRecheck = async () => {
                      await open();
                      mockDuplicateCheck.mockResolvedValueOnce(NO_MATCH);
                      mockApiPost.mockRejectedValueOnce(CONFLICT);
                      const recheck = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(2));
                      expect(sentRequests()).toHaveLength(1);
                      return recheck;
                    };

                    it("keeps the send locked while the automatic recheck after a 409 is out, and asks for confirmation when it answers", async () => {
                      const recheck = await startRecheck();

                      expect(sendButton()).toBeDisabled();
                      fireEvent.click(sendButton());
                      await act(async () => {});
                      expect(duplicateChecks()).toBe(2);
                      expect(sentRequests()).toHaveLength(1);

                      await act(async () => { recheck.resolve(FOUND); });

                      expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");
                      expect(sentRequests()).toHaveLength(1);
                      expect(duplicateChecks()).toBe(2);
                    });

                    it("keeps the lock when the recheck after a 409 fails, and frees it for a retry", async () => {
                      const recheck = await startRecheck();

                      await act(async () => { recheck.reject(new Error("network down")); });

                      expect(sentRequests()).toHaveLength(1);
                      expect(sendButton()).toBeEnabled();
                    });

                    it.each(["success", "failure"] as const)(
                      "frees the retry at once when the recheck after a 409 is taken back, and ignores its late %s",
                      async (kind) => {
                        const recheck = await startRecheck();
                        const original = body().value;

                        disconnect();
                        typeInto("grant", "1,700,000");
                        // Nothing waits for the abandoned request: the screen asks to be checked again.
                        await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                        expect(sendButton()).toBeEnabled();
                        typeInto("grant", "1,800,000");
                        expect(body().value).toBe(original);
                        await reconnect();
                        expect(sendButton()).toBeEnabled();

                        const retry = pendingCheck();
                        fireEvent.click(sendButton());
                        await waitFor(() => expect(duplicateChecks()).toBe(3));
                        expect(sendButton()).toBeDisabled();
                        await act(async () => {
                          if (kind === "success") recheck.resolve(FOUND);
                          else recheck.reject(new Error("network down"));
                        });

                        // The old recheck neither opens its dialog, nor sends, nor frees the retry.
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(sentRequests()).toHaveLength(1);
                        expect(sendButton()).toBeDisabled();
                        expect(successOf()).not.toBeInTheDocument();

                        await act(async () => { retry.resolve(NO_MATCH); });
                        await waitFor(() => expect(sentRequests()).toHaveLength(2));
                        expect(sentRequests()[1]!.message).toBe(original);
                        expect(sentRequests()[1]!.idempotencyKey).toBe(sentRequests()[0]!.idempotencyKey);
                        await act(async () => {});
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(sentRequests()).toHaveLength(2);
                      },
                    );

                    it("lets a retry go on after the recheck was taken back for another year, before the old request answers", async () => {
                      const recheck = await startRecheck();

                      yearsMove([LAST, NOW]);
                      yearsMove([LAST, NOW, NEXT]);

                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                      mockDuplicateCheck.mockResolvedValueOnce(NO_MATCH);
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(sentRequests()).toHaveLength(2));
                      await act(async () => { recheck.resolve(FOUND); });
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(2);
                    });
                  });

                  describe("a period typed in the box that has the focus", () => {
                    const KEPT = `한봄|10|${AMOUNTS[NEXT]}`;
                    const typeFifteen = async (user: ReturnType<typeof typist>) => {
                      await user.clear(field("duration"));
                      await user.type(field("duration"), "15");
                      expect(field("duration").value).toBe("15");
                      expect(body().value).toBe(KEPT);
                    };

                    const retype = async (user: ReturnType<typeof typist>, text: string) => {
                      await user.clear(field("duration"));
                      await user.type(field("duration"), text);
                    };
                    const SENT = "메시지 발송 요청이 접수되었습니다.";

                    it("holds the queued quote when the connection returns before the box is left, and takes it back when another period is left", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await typeFifteen(user);
                      await reconnect();

                      // Not sent and not given up either: the period is not finished.
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      // What is on the screen is still what the box was left with: nothing moved.
                      expect(field("duration").value).toBe("15");
                      expect(body().value).toBe(KEPT);
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe("한봄|15|{{fullPrice}}/{{grant}}/{{actualPrice}}");
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("does not revive a send taken back by the period that was left, and sends the original quote on a new attempt", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await typeFifteen(user);
                      await user.tab();
                      await act(async () => {});
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(KEPT);
                      expect(sentRequests()).toHaveLength(0);
                      mockDuplicateCheck.mockClear();

                      const [request] = await send(1);
                      expect(request!.message).toBe(KEPT);
                      expect(request!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                    });

                    it("keeps the queued quote waiting while the same period is typed again offline, and sends it once the connection returns", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      // Nothing is taken back while the box holds something half typed.
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      expect(body().value).toBe(KEPT);
                      expect(sentRequests()).toHaveLength(0);

                      await reconnect();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("sends the queued quote once, and only when the box is left, if the connection returns before and the same period is typed again", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await typeFifteen(user);
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      await retype(user, "10");
                      await act(async () => {});
                      // Typed back to what it was, but the box is not left yet.
                      expect(sentRequests()).toHaveLength(0);
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    const disconnect = () => act(() => onlineManager.setOnline(false));

                    it("keeps waiting when the connection goes again before the box is left, and sends the unchanged quote once when it returns", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});

                      // Offline again: nothing is posted into it, and the button is not given back.
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();

                      await reconnect();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("keeps waiting through every disconnect and reconnect, and sends once", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeDisabled();

                      await reconnect();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("takes the send back at once when the quote is changed while it waits offline after the box was left", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeDisabled();

                      typeInto("grant", "1,700,000");
                      await act(async () => {});

                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                    });

                    // Offline again after the first reconnect, the box left: the amounts changed and put back are
                    // each committed on the screen, and the send that never reached the network is not brought
                    // back by the quote being the same again.
                    const offlineAgainWithBoxLeft = async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeDisabled();
                    };

                    it("does not send the old attempt when the amounts are changed and put back while it waits offline after the box was left", async () => {
                      await offlineAgainWithBoxLeft();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      typeInto("grant", "1,700,000");
                      typeInto("grant", "1,800,000");
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();

                      // Asked to be checked again, it goes out once, from a check of its own.
                      mockDuplicateCheck.mockClear();
                      const [request] = await send(1);
                      expect(request!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                      expect(request!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("does not send the old attempt when the template text is changed and put back while it waits offline after the box was left", async () => {
                      await offlineAgainWithBoxLeft();

                      refreshTemplate(CHANGED_BODY);
                      refreshTemplate(`{{name}}|{{duration}}|${ALL}`);
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("leaves a send alone that is already on the network when the amounts are changed and put back", async () => {
                      await open();
                      let answer!: () => void;
                      mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                        new Promise((resolve) => { answer = () => resolve(validSmsResponse(payload.receiver)); }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(sentRequests()).toHaveLength(1));

                      typeInto("grant", "1,700,000");
                      typeInto("grant", "1,800,000");
                      await act(async () => {});

                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      expect(sentRequests()).toHaveLength(1);
                      await act(async () => { answer(); });
                      expect(sentRequests()).toHaveLength(1);
                    });

                    // The first reconnect frees the send from the connection's pause, but it still waits for the
                    // box: it is not on the network yet, so a year that changes is taken back all the same.
                    it("takes a send waiting for the box back when the price year moves and comes back after the first reconnect", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      disconnect();
                      yearsMove([LAST, NOW]);
                      // At once, with the box still holding the focus.
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      expect(sendButton()).toBeEnabled();
                      expect(field("duration")).toHaveFocus();
                      yearsMove([LAST, NOW, NEXT]);
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(KEPT);
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeEnabled();
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    });

                    it("lets a new attempt through after one waiting for the box was taken back for its year, and the old one cannot clobber it", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      await reconnect();
                      yearsMove([LAST, NOW]);
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      yearsMove([LAST, NOW, NEXT]);
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeEnabled();

                      const [request] = await send(1);
                      expect(request!.message).toBe(KEPT);
                      expect(request!.idempotencyKey).toBe(idempotencyKey);
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                    });

                    // The first reconnect frees the send from the connection's pause, but it still waits for the
                    // box: what is committed of the quote (here its template text) is compared at once, so a
                    // change that comes back before the box is left does not bring the send back.
                    it("takes a send waiting for the box back when the template text changes and comes back after the first reconnect", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      refreshTemplate(CHANGED_BODY);
                      // At once, with the box still holding the focus and nothing of it committed.
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      expect(sendButton()).toBeEnabled();
                      expect(field("duration")).toHaveFocus();
                      refreshTemplate(WITH_ALL);
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(KEPT);
                      disconnect();
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeEnabled();
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    });

                    it("takes a send waiting offline back when the template text changes and comes back while the box has the focus", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      refreshTemplate(CHANGED_BODY);
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      refreshTemplate(WITH_ALL);
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeEnabled();
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    });

                    it("keeps a send waiting for the box when the template is refreshed with the same text and the same period is typed", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      await reconnect();
                      refreshTemplate(WITH_ALL);
                      await user.type(field("duration"), "10");
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    it("sends nothing when the page is left while the send waits offline after the box was left", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      mounted.rerender(<QueryClientProvider client={queryClient}><div /></QueryClientProvider>);
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                    });

                    it("does not keep waiting for a box whose input the refreshed template no longer has", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await typeFifteen(user);
                      await reconnect();
                      expect(sendButton()).toBeDisabled();
                      mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: `{{name}}|${AMOUNTS[NEXT]}` }]);
                      sameClient();
                      await act(async () => {});

                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("sends nothing when the page is left while the send waits for the box to be left", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await typeFifteen(user);
                      await reconnect();
                      mounted.rerender(<QueryClientProvider client={queryClient}><div /></QueryClientProvider>);
                      await act(async () => {});

                      expect(sentRequests()).toHaveLength(0);
                    });

                    it("does not clear what is being typed when the answer to the send before it arrives", async () => {
                      const user = typist();
                      await open();
                      let answer!: () => void;
                      mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                        new Promise((resolve) => { answer = () => resolve(validSmsResponse(payload.receiver)); }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(sentRequests()).toHaveLength(1));

                      await typeFifteen(user);
                      await act(async () => { answer(); });

                      expect(screen.getByText(SENT)).toBeInTheDocument();
                      expect(chip("한봄")).toBeInTheDocument();
                      expect(field("duration").value).toBe("15");
                      expect(body().value).toBe(KEPT);
                      await user.tab();
                      await act(async () => {});
                      // The period typed is the one of the draft that stayed.
                      expect(chip("한봄")).toBeInTheDocument();
                      expect(body().value).toBe("한봄|15|{{fullPrice}}/{{grant}}/{{actualPrice}}");
                      expect(sentRequests()).toHaveLength(1);
                    });

                    const CHECKED = { data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current" } };
                    const startCheck = async () => {
                      let answer!: (value: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
                      return () => act(async () => { answer(CHECKED); });
                    };

                    it("waits for the box to be left when the duplicate check answers, and takes the changed quote back with a message", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();

                      await typeFifteen(user);
                      await answer();

                      // The period is not finished: nothing is judged or sent from what is typed.
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      await user.tab();
                      await act(async () => {});

                      expect(body().value).toBe("한봄|15|{{fullPrice}}/{{grant}}/{{actualPrice}}");
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("sends the unchanged quote once, after the box is left, when the period typed is the one it had", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "1");
                      await answer();
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await user.type(field("duration"), "0");
                      expect(sentRequests()).toHaveLength(0);
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("keeps waiting for the box through every disconnect and reconnect, then sends the unchanged quote once", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();

                      await user.clear(field("duration"));
                      act(() => onlineManager.setOnline(false));
                      await answer();
                      await reconnect();
                      act(() => onlineManager.setOnline(false));
                      await reconnect();
                      await user.type(field("duration"), "10");
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    it("takes the send back with a message when the quote changed before the duplicate check answered", async () => {
                      await open();
                      const answer = await startCheck();

                      typeInto("grant", "1,700,000");
                      await answer();

                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("shows the duplicate dialog for the unchanged quote after the box is left, and sends once on its approval", async () => {
                      const user = typist();
                      await open();
                      let answer!: (value: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "10");
                      await act(async () => {
                        answer({ data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current" } });
                      });
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      await user.tab();

                      expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");
                      expect(sentRequests()).toHaveLength(0);
                      fireEvent.click(screen.getByRole("button", { name: "확인 후 발송" }));
                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                    });

                    // A change of the quote that was finished takes the check back for good: the same
                    // quote put back afterwards is not the one that was asked about.
                    it("does not send from the answer when another period was left offline and the original one put back before it", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();
                      disconnect();

                      await typeFifteen(user);
                      await user.tab();
                      await act(async () => {});
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(KEPT);
                      await reconnect();
                      await answer();

                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                    });

                    it("does not open the duplicate dialog of the original quote after it was changed and put back", async () => {
                      const user = typist();
                      await open();
                      let answer!: (value: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));

                      await typeFifteen(user);
                      await user.tab();
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {
                        answer({ data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current" } });
                      });

                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    });

                    it("lets a new attempt made after the change go on, whatever the old check answers later", async () => {
                      const user = typist();
                      await open();
                      const answerOld = await startCheck();
                      await typeFifteen(user);
                      await user.tab();
                      await act(async () => {});
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeEnabled();

                      let answerNew!: (value: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve) => { answerNew = resolve; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(2));
                      expect(sendButton()).toBeDisabled();
                      await answerOld();

                      // The late answer of the old check neither sends nor frees the new attempt.
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                        Promise.resolve(validSmsResponse(payload.receiver)));
                      await act(async () => { answerNew(CHECKED); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(2);
                    });

                    it("does not hold a failed old check against the new attempt either", async () => {
                      const user = typist();
                      await open();
                      let failOld!: (error: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((_resolve, reject) => { failOld = reject; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
                      await typeFifteen(user);
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeEnabled();
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {});
                      mockDuplicateCheck.mockReturnValueOnce(new Promise(() => {}));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(2));

                      await act(async () => { failOld(new Error("network down")); });

                      expect(sendButton()).toBeDisabled();
                      expect(sentRequests()).toHaveLength(0);
                    });

                    it("keeps the check when the period typed away is typed back before the box is left", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();
                      await typeFifteen(user);
                      await retype(user, "10");

                      await answer();
                      expect(sentRequests()).toHaveLength(0);
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });
                  });

                  describe("after a queued send was taken back", () => {
                    it("sends the original quote again when the amounts are put back, and checks it again", async () => {
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      typeInto("grant", "1,700,000");
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      typeInto("grant", "1,800,000");
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      mockDuplicateCheck.mockClear();

                      const [request] = await send(1);
                      expect(request!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                      expect(request!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("sends a changed quote on a new attempt of its own after one was taken back", async () => {
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      typeInto("grant", "1,700,000");
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeEnabled();
                      mockDuplicateCheck.mockClear();

                      const [request] = await send(1);
                      expect(request!.message).toBe("한봄|10|2,300,000/1,700,000/500,000");
                      expect(request!.idempotencyKey).not.toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                    });

                    it("sends it when the connection returns after the quote is put back and sent again while offline", async () => {
                      await open();
                      await queueSend();

                      typeInto("grant", "1,700,000");
                      typeInto("grant", "1,800,000");
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(2));
                      await act(async () => {});
                      await reconnect();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });
                  });

                  it("sends nothing when the page is left while the send waits", async () => {
                    await open();
                    await queueSend();

                    // The page goes while the app, and so the queued request, stays.
                    mounted.rerender(<QueryClientProvider client={queryClient}><div /></QueryClientProvider>);
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                  });
                });

                it("are sent when the years did not move the year", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");

                  yearsMoveTo([LAST, NOW, NEXT]);

                  const [request] = await send(1);
                  expect(request!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                });
              });
            });

          });
        });
      });
    });

    describe("refused pick in the number field of a template without a name", () => {
      const numbers = (count: number) =>
        Array.from({ length: count }, (_, index) => `010-0000-${String(index + 1).padStart(4, "0")}`).join(",");
      const numberField = () => screen.getByLabelText(/휴대 전화번호/) as HTMLInputElement;

      async function pickInNumberField(name: string, typed: string) {
        fireEvent.focus(numberField());
        fireEvent.change(numberField(), { target: { value: typed } });
        const row = await waitFor(() => {
          const match = screen
            .getAllByText(name)
            .find((element) => !element.closest('[data-component$="recipient_row_chips"]'));
          expect(match).toBeDefined();
          return match!;
        });
        fireEvent.click(row);
        fireEvent.blur(numberField());
      }

      it.each([
        ["already added", "박서연", "서연", "이미 추가된 수신자예요"],
        ["over the limit", "이수빈", "수빈", "수신자는 최대 50명까지예요"],
        ["without a number", "정하늘", "하늘", "연락처가 없는 고객이에요"],
        ["without a number and no recipient", "정하늘", "하늘", "연락처가 없는 고객이에요"],
      ])("says why and holds nothing of a client %s", async (state, name, typed, message) => {
        mockUseAllClients.mockReturnValue({
          data: [clientA, clientB, { ...clientB, id: 10, name: "정하늘", phone: "" }],
          isLoading: false,
        });
        mockBranchTemplate("{{address}} 안내");
        renderPage();
        await selectTemplate("지점 안내");
        if (state !== "without a number and no recipient") await pickInNumberField("박서연", "박서연");
        if (state === "over the limit") {
          await addManualRecipient(numbers(49));
          await waitFor(() => expect(chip("010-0000-0049")).toBeInTheDocument());
        }

        await pickInNumberField(name, typed);

        expect(receiverSlot()).toHaveTextContent(message);
        expect(numberField()).toHaveValue("");
      });
    });

    describe("bank account", () => {
      const ACCOUNT = "{{name}} {{bankName}} {{accNum}}";

      async function typeAccount() {
        await selectTemplate("지점 안내");
        fireEvent.change(field("bankName"), { target: { value: "국민은행" } });
        fireEvent.change(field("accNum"), { target: { value: "111-22-333" } });
      }

      function expectAccount(bankName: string, accNum: string) {
        expect(field("bankName").value).toBe(bankName);
        expect(field("accNum").value).toBe(accNum);
      }

      beforeEach(() => mockBranchTemplate(ACCOUNT));

      it("drops an account typed before a pick together with that client's chip", async () => {
        renderPage();
        await typeAccount();

        await pick("박서연");
        expectAccount("국민은행", "111-22-333");
        removeChip("박서연");

        expectAccount("", "");
      });

      it.each(["picked over", "removed"])(
        "empties an account filled from a client's area once that client is %s",
        async (mode) => {
          renderPage();
          await selectTemplate("금액 및 계좌번호");
          await pick("박서연");
          await waitFor(() => expect(body().value).toContain("351-1268-7728-43"));
          await selectTemplate("지점 안내");
          expectAccount("농협은행", "351-1268-7728-43");

          if (mode === "removed") removeChip("박서연");
          else await pick("이수빈");

          expectAccount("", "");
        },
      );

      it("keeps an account typed after a price message was sent", async () => {
        const base = mockUseSystemTemplate.getMockImplementation()!;
        mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
          ? {
            data: {
              id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
              content: "{{name}} {{fullPrice}}원 {{bankName}} {{accNum}}",
              requiredVariables: [], customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
            },
          }
          : base(key));
        renderPage();
        await selectTemplate("금액 및 계좌번호");
        await pick("박서연");
        await waitFor(() => expect(body().value).toContain("2,196,000원"));
        await send(1);
        await waitFor(() => expect(chip("박서연")).not.toBeInTheDocument());
        await typeAccount();

        await pick("이수빈");

        expectAccount("국민은행", "111-22-333");
      });
    });

    describe("service end notice", () => {
      const preparations = new Map<number, (value: unknown) => void>();
      const preparation = (client: Client, receipt: string) => ({
        data: {
          clientId: client.id,
          clientName: client.name,
          recipientPhone: client.phone,
          documentId: `doc-${client.id}`,
          receiptUrl: `https://m.admin.babyjamjam.com/receipt/${receipt}`,
          expiresAt: "2026-09-24T00:00:00.000Z",
        },
      });
      const textOfA = "박서연 산모님 영수증: https://m.admin.babyjamjam.com/receipt/receipt-7";

      async function openPreparedForA() {
        preparations.clear();
        mockApiPost.mockImplementation((_url: string, payload: { clientId: number }) =>
          new Promise((resolve) => preparations.set(payload.clientId, resolve)));
        renderPage();
        await selectTemplate("서비스 종료 안내");
        await pick("박서연");
        await waitFor(() => expect(preparations.has(7)).toBe(true));
        await act(async () => preparations.get(7)!(preparation(clientA, "receipt-7")));
        await waitFor(() => expect(body().value).toBe(textOfA));
      }

      it("drops the removed mother's name and receipt link", async () => {
        await openPreparedForA();

        removeChip("박서연");

        expectNothingOfA(body().value);
        await selectTemplate("서비스 안내");
        expectNothingOfA(body().value);
      });

      it("shows nothing of the replaced mother while the next receipt link is prepared", async () => {
        await openPreparedForA();

        await pick("이수빈");

        expectNothingOfA(body().value);
        expect(body().value).toContain("이수빈");
        await waitFor(() => expect(preparations.has(8)).toBe(true));
        await act(async () => preparations.get(8)!(preparation(clientB, "receipt-8")));
        await waitFor(() => expect(body().value).toBe(
          "이수빈 산모님 영수증: https://m.admin.babyjamjam.com/receipt/receipt-8",
        ));
      });

      it("drops the link prepared for the chip that was left after another one was removed", async () => {
        preparations.clear();
        renderPage();
        await selectTemplate("서비스 안내");
        await pick("박서연");
        await pick("이수빈");
        removeChip("이수빈");
        mockApiPost.mockImplementation((_url: string, payload: { clientId: number }) =>
          new Promise((resolve) => preparations.set(payload.clientId, resolve)));
        await selectTemplate("서비스 종료 안내");
        await waitFor(() => expect(preparations.has(7)).toBe(true));
        await act(async () => preparations.get(7)!(preparation(clientA, "receipt-7")));
        await waitFor(() => expect(body().value).toBe(textOfA));

        await pick("박서연");
        expect(body().value).toBe(textOfA);
        removeChip("박서연");

        expectNothingOfA(body().value);
      });

      const prepareCalls = () => mockApiPost.mock.calls.filter(([url]) => url === "/receipt-links/prepare");

      async function expectSendableForA() {
        await waitFor(() => expect(receiverSlot()).toBeEmptyDOMElement());
        fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
        await waitFor(() => expect(mockApiPost).toHaveBeenCalledWith("/receipt-links/send", {
          documentId: "doc-7", clientId: 7, recipientPhone: "01077778888",
        }));
      }

      it("keeps the receipt link when the same mother is picked again", async () => {
        await openPreparedForA();

        await pick("박서연");

        expect(body().value).toBe(textOfA);
        await waitFor(() => expect(prepareCalls()).toHaveLength(2));
        await act(async () => preparations.get(7)!(preparation(clientA, "receipt-7")));
        await expectSendableForA();
      });

      it("prepares again when the same mother is picked after a failed preparation", async () => {
        let attempts = 0;
        mockApiPost.mockImplementation((url: string) => {
          if (url !== "/receipt-links/prepare") return Promise.resolve({ data: { jobId: "job-7" } });
          attempts += 1;
          return attempts === 1
            ? Promise.reject(new Error("refused"))
            : Promise.resolve(preparation(clientA, "receipt-7"));
        });
        renderPage();
        await selectTemplate("서비스 종료 안내");
        await pick("박서연");
        await waitFor(() => expect(attempts).toBe(1));
        await act(async () => {});

        await pick("박서연");

        await waitFor(() => expect(body().value).toBe(textOfA));
        await expectSendableForA();
      });

      it("shows the name typed after the pick when the mother is removed", async () => {
        await openPreparedForA();
        fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "홍길순" } });

        removeChip("박서연");

        expect(screen.getByLabelText(/산모님 성함/)).toHaveValue("홍길순");
        expect(body().value).toContain("홍길순 산모님");
        expectNothingOfA(body().value);
      });

      it.each(["no recipient yet", "a typed number only", "a removed mother"])(
        "keeps the name box and the text the same after typing on the notice with %s",
        async (state) => {
          mockBranchTemplate("{{name}} 산모님 안내");
          if (state === "a removed mother") {
            await openPreparedForA();
            typeName("홍");
            removeChip("박서연");
          } else {
            renderPage();
            await selectTemplate("지점 안내");
            if (state === "a typed number only") await addManualRecipient("010-1234-5678");
            await selectTemplate("서비스 종료 안내");
          }

          typeName("홍길순");
          await selectTemplate("지점 안내");

          expect(nameBox()).toHaveValue("홍길순");
          expect(body().value).toBe("홍길순 산모님 안내");
        },
      );

      it("keeps letters typed beside a picked mother out of the notice and the next text", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        await openPreparedForA();

        typeName("홍");

        expect(body().value).toBe(textOfA);
        await expectSendableForA();
        await selectTemplate("지점 안내");
        expect(nameBox()).toHaveValue("");
        expect(body().value).toBe("박서연 산모님 안내");
      });

      it("keeps a typed name in the box across the notice while a client chip stays", async () => {
        await openNameOnlyWithA();
        await addManualRecipient("010-1234-5678");
        await waitFor(() => expect(chip("010-1234-5678")).toBeInTheDocument());
        typeName("홍길순");

        await selectTemplate("서비스 종료 안내");
        await selectTemplate("지점 안내");

        expect(nameBox()).toHaveValue("홍길순");
        expect(body().value).toBe("홍길순 산모님 안내");
      });
    });

    describe("client given in the link", () => {
      async function openFreeForm() {
        mockSearchParams = new URLSearchParams({ clientId: "7" });
        renderPage();
        await selectTemplate("직접 작성");
        fireEvent.change(body(), { target: { value: "안내드립니다" } });
      }

      it("does not send a removed link client's id with a typed number", async () => {
        await openFreeForm();
        removeChip("박서연");
        await addManualRecipient("010-1234-5678");

        const [request] = await send(1);

        expect(request).toMatchObject({ receiver: "010-1234-5678" });
        expect(request).not.toHaveProperty("clientId");
      });

      it("sends the next picked client's id, not the link client's", async () => {
        await openFreeForm();
        removeChip("박서연");
        fireEvent.change(screen.getByLabelText(/휴대 전화번호/), { target: { value: "이수빈" } });
        fireEvent.click(await screen.findByText("이수빈"));
        fireEvent.change(body(), { target: { value: "안내드립니다" } });

        const [request] = await send(1);

        expect(request).toMatchObject({ receiver: "010-9999-8888", clientId: 8, recipientName: "이수빈" });
      });

      it("does not carry the link client's id into the message after the one sent to them", async () => {
        await openFreeForm();
        await send(1);
        await waitFor(() => expect(chip("박서연")).not.toBeInTheDocument());
        await addManualRecipient("010-1234-5678");
        fireEvent.change(body(), { target: { value: "다음 안내" } });

        const [, next] = await send(2);

        expect(next).toMatchObject({ receiver: "010-1234-5678" });
        expect(next).not.toHaveProperty("clientId");
      });

      it("keeps the picked client's values when the link client turns up later and is removed", async () => {
        mockSearchParams = new URLSearchParams({ clientId: "7", template: "SERVICE_INFO" });
        mockUseAllClients.mockReturnValue({ data: [clientC], isLoading: false });
        const { rerender } = renderPage();
        await pick("최다온");
        await waitFor(() => expect(body().value).toContain("최다온"));
        mockUseAllClients.mockReturnValue({ data: [clientA, clientC], isLoading: false });
        rerender(
          <QueryClientProvider client={new QueryClient()}>
            <NewMessagePage />
          </QueryClientProvider>,
        );
        await waitFor(() => expect(chip("박서연")).toBeInTheDocument());

        removeChip("박서연");

        expect(body().value).toContain("최다온");
      });

      it("sends no client id with a number typed for a link client who has no stored phone", async () => {
        mockUseAllClients.mockReturnValue({ data: [{ ...clientA, phone: "" }], isLoading: false });
        await openFreeForm();
        await addManualRecipient("010-1234-5678");

        const [request] = await send(1);

        expect(request).toMatchObject({ receiver: "010-1234-5678" });
        expect(request).not.toHaveProperty("clientId");
      });

      it("sends no client id when a typed number joins the link client", async () => {
        await openFreeForm();
        await addManualRecipient("010-1234-5678");
        // The free-form search field adds a typed number a moment after Enter.
        await waitFor(() => expect(chip("010-1234-5678")).toBeInTheDocument());

        const [request] = await send(1);

        expect(request).toMatchObject({ receiver: "010-7777-8888,010-1234-5678" });
        expect(request).not.toHaveProperty("clientId");
      });

      it.each(["loaded", "arriving late"])(
        "keeps what was typed for the link client, %s, when she is picked again",
        async (arrival) => {
          mockSearchParams = new URLSearchParams({ clientId: "7", template: "SERVICE_INFO" });
          mockSheetTemplate();
          mockApiPost.mockRejectedValue(new Error("refused"));
          if (arrival === "arriving late") mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
          const { rerender } = renderPage();
          mockUseAllClients.mockReturnValue({ data: [clientA], isLoading: false });
          rerender(
            <QueryClientProvider client={new QueryClient()}>
              <NewMessagePage />
            </QueryClientProvider>,
          );
          await waitFor(() => expect(chip("박서연")).toBeInTheDocument());
          fireEvent.change(field("address"), { target: { value: "직접 고친 주소" } });
          await selectTemplate("서비스 종료 안내");
          await waitFor(() => expect(mockApiPost).toHaveBeenCalledWith("/receipt-links/prepare", { clientId: 7 }));
          await act(async () => {});

          await pick("박서연");
          await selectTemplate("서비스 안내");

          expect(field("address").value).toBe("직접 고친 주소");
        },
      );

      it("drops the name of a link client that resolved late once its chip is removed", async () => {
        mockSearchParams = new URLSearchParams({ clientId: "7", template: "SERVICE_INFO" });
        mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
        const { rerender } = renderPage();
        mockUseAllClients.mockReturnValue({ data: [clientA], isLoading: false });
        rerender(
          <QueryClientProvider client={new QueryClient()}>
            <NewMessagePage />
          </QueryClientProvider>,
        );
        await waitFor(() => expect(body().value).toContain("박서연"));

        removeChip("박서연");

        expectNothingOfA(body().value);
      });
    });

    describe("a draft for each recipient", () => {
      const NOW = new Date().getFullYear();
      const NEXT = NOW + 1;
      // [type][year][duration] -> full price, grant, own share.
      const TABLE: Record<string, Record<number, Record<string, [string, string, string]>>> = {
        "A통합2형": {
          [NOW]: { "10": ["2196000", "1734000", "462000"], "15": ["2848000", "2114000", "734000"] },
          [NEXT]: { "10": ["2300000", "1800000", "500000"], "15": ["3000000", "2200000", "800000"] },
        },
        "B가1형": {
          [NOW]: { "10": ["4100000", "3100000", "1000000"], "15": ["5100000", "4100000", "1000000"] },
          [NEXT]: { "10": ["4300000", "3200000", "1100000"], "15": ["5300000", "4200000", "1100000"] },
        },
      };
      let loadedYears: number[] = [];
      let loadingYears: number[] = [];

      const mother = (over: Partial<Client>): Client => ({
        ...clientA,
        startDate: `${NOW}-03-02T00:00:00.000Z`,
        endDate: `${NOW}-03-13T00:00:00.000Z`,
        fullPrice: null,
        grant: null,
        actualPrice: null,
        ...over,
      });
      const han = mother({
        id: 31, name: "한봄", phone: "01031310000", type: "A통합-2형", duration: 10,
      });
      const jung = mother({
        id: 32, name: "정여름", phone: "01032320000", type: "B가-1형", duration: 15, areaId: "Namdonggu",
        startDate: `${NEXT}-03-02T00:00:00.000Z`, endDate: `${NEXT}-03-13T00:00:00.000Z`,
      });
      const yoon = mother({
        id: 33, name: "윤가을", phone: "01033330000", type: "A통합-2형", duration: 15,
        fullPrice: "2,000,000", grant: "1,500,000", actualPrice: "500,000",
      });
      const untyped = mother({ id: 34, name: "서겨울", phone: "01034340000", type: null, duration: null });

      const CONTENT = "{{name}}|{{type}}|{{duration}}|{{fullPrice}}/{{grant}}/{{actualPrice}}|{{accNum}}";
      const SEOGU = "351-1268-7728-43";
      const NAMDONG = "171777-52-129984";
      const HAN = `한봄|A통합2형|10|2,196,000/1,734,000/462,000|${SEOGU}`;
      const JUNG = `정여름|B가1형|15|5,300,000/4,200,000/1,100,000|${NAMDONG}`;
      const YOON = `윤가을|A통합2형|15|2,000,000/1,500,000/500,000|${SEOGU}`;

      beforeEach(() => {
        loadedYears = [NOW, NEXT];
        loadingYears = [];
        mockUseAllClients.mockReturnValue({ data: [han, jung, yoon, untyped], isLoading: false });
        mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => ({
          data: loadedYears.includes(year)
            ? Object.entries(TABLE[type]?.[year] ?? {}).map(([duration, [fullPrice, grant, actualPrice]]) => (
              { id: Number(duration), type, duration, fullPrice, grant, actualPrice, year }
            ))
            : [],
          isLoading: Boolean(type) && loadingYears.includes(year),
        }));
        const base = mockUseSystemTemplate.getMockImplementation()!;
        mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
          ? {
            data: {
              id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
              content: CONTENT,
              requiredVariables: ["name", "type", "duration", "fullPrice", "grant", "actualPrice", "accNum"]
                .map((variable) => ({ key: variable, label: variable, type: "string", required: true })),
              customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
            },
          }
          : base(key));
        mockDuplicateCheck.mockReset();
        mockDuplicateCheck.mockResolvedValue({ data: {
          checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash",
        } });
      });

      const chipButton = (name: string) => screen.getByRole("button", {
        name: new RegExp(`^${name}( ?, 입력 필요)?$`),
      });
      const choose = (name: string) => fireEvent.click(chipButton(name));
      const shown = () => document.querySelectorAll('[data-slot="recipient-chip-select"][aria-pressed="true"]');
      const expectShown = (name: string) => expect(chipButton(name)).toHaveAttribute("aria-pressed", "true");
      const incomplete = (name: string) => chipButton(name).getAttribute("aria-pressed") === "false"
        && chipButton(name).textContent!.includes("입력 필요");
      const textLabel = () => document.querySelector('label[for="body"]')!.textContent;
      const option = async (label: string, name: string) => {
        fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "ArrowDown" });
        fireEvent.click(await screen.findByRole("option", { name }));
      };
      const select = (label: string) => screen.getByRole("combobox", { name: label });
      const edit = (value: string) => fireEvent.change(body(), { target: { value } });
      const receiverBox = () => screen.getByLabelText(/휴대 전화번호/) as HTMLInputElement;
      async function addNumber(number: string, chipName = number) {
        fireEvent.focus(receiverBox());
        fireEvent.change(receiverBox(), { target: { value: number } });
        fireEvent.keyDown(receiverBox(), { key: "Enter" });
        await waitFor(() => expect(chip(chipName)).toBeInTheDocument());
      }
      // Focus and type, as a person does: a box whose name a chip has taken empties on focus.
      const type = (value: string) => {
        fireEvent.focus(nameBox());
        typeName(value);
      };
      const duplicateChecks = () => mockDuplicateCheck.mock.calls.map(([, payload]) => payload);
      const pressSend = async () => {
        fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
        await act(async () => {});
      };
      const summaryOf = (requests: Record<string, unknown>[]) => requests.map((request) => ({
        receiver: request.receiver,
        clientId: request.clientId,
        recipientName: request.recipientName,
        message: request.message,
      }));
      const request = (client: Client, message: string) => ({
        receiver: client.phone!.replace(/(\d{3})(\d{4})(\d{4})/, "$1-$2-$3"),
        clientId: client.id,
        recipientName: client.name,
        message,
      });

      let view: ReturnType<typeof renderPage>;
      async function openPrice() {
        view = renderPage();
        await selectTemplate("금액 및 계좌번호");
      }
      const answerArrives = () => view.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <NewMessagePage />
        </QueryClientProvider>,
      );

      it("sends each of two recipients her own text, name and number", async () => {
        mockBranchTemplate("{{name}} 산모님 {{address}}");
        mockUseAllClients.mockReturnValue({ data: [clientA, clientC], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        await pick("박서연");
        await pick("최다온");

        const requests = await send(2);

        expect(summaryOf(requests)).toEqual([
          request(clientA, "박서연 산모님 인천 연수구 송도대로 1"),
          request(clientC, "최다온 산모님 부천시 중동"),
        ]);
        expect(duplicateChecks()).toEqual(requests);
      });

      it("prices three recipients by their own type, duration, year and amounts", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        await pick("윤가을");

        const requests = await send(3);

        expect(summaryOf(requests)).toEqual([request(han, HAN), request(jung, JUNG), request(yoon, YOON)]);
      });

      it("shows the chosen chip's fields, summary, text and copy, and the last added first", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");

        expectShown("정여름");
        expect(textLabel()).toBe("메시지 본문 · 정여름 님");
        expect(body().value).toBe(JUNG);

        choose("한봄");

        expectShown("한봄");
        expect(shown()).toHaveLength(1);
        expect(textLabel()).toBe("메시지 본문 · 한봄 님");
        expect(body().value).toBe(HAN);
        expect(select("바우처 유형 *")).toHaveTextContent("A통합-2형");
        expect(select("서비스 기간 *")).toHaveTextContent("10일");
        expect(select("바우처 연도 *")).toHaveTextContent(`${NOW}년`);
        expect(select("지역 *")).toHaveTextContent("서구");
        expect(screen.getByText("2,196,000")).toBeInTheDocument();
        expect(screen.queryByText("5,300,000")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "복사" }));
        expect(mockClipboardWriteText).toHaveBeenLastCalledWith(HAN);

        choose("정여름");

        expect(body().value).toBe(JUNG);
        expect(select("바우처 유형 *")).toHaveTextContent("B가-1형");
        expect(select("서비스 기간 *")).toHaveTextContent("15일");
        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(select("지역 *")).toHaveTextContent("남동구");
      });

      it("keeps what was changed on one recipient to that recipient", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");

        choose("한봄");
        await option("서비스 기간 *", "15일");
        edit("한봄에게만 쓴 글");
        choose("정여름");
        expect(body().value).toBe(JUNG);
        await option("바우처 연도 *", `${NOW}년`);
        await option("서비스 기간 *", "10일");
        const jungNow = `정여름|B가1형|10|4,100,000/3,100,000/1,000,000|${NAMDONG}`;
        expect(body().value).toBe(jungNow);
        edit(`${jungNow} 끝`);
        choose("한봄");
        expect(body().value).toBe("한봄에게만 쓴 글");
        expect(select("서비스 기간 *")).toHaveTextContent("15일");
        expect(select("바우처 연도 *")).toHaveTextContent(`${NOW}년`);
        expect(screen.getByText("2,848,000")).toBeInTheDocument();

        const requests = await send(2);

        expect(summaryOf(requests)).toEqual([request(han, "한봄에게만 쓴 글"), request(jung, `${jungNow} 끝`)]);
      });

      it("writes nothing when the selects change because another chip was chosen", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        await act(async () => {});
        edit("정여름 손글");
        choose("한봄");
        await act(async () => {});
        edit("한봄 손글");
        await option("바우처 연도 *", `${NEXT}년`);
        await option("서비스 기간 *", "15일");
        edit("한봄 손글");

        for (const name of ["정여름", "한봄", "정여름", "한봄"]) {
          choose(name);
          await act(async () => {});
          expect(body().value).toBe(`${name} 손글`);
        }
        expect(select("서비스 기간 *")).toHaveTextContent("15일");
        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(select("지역 *")).toHaveTextContent("서구");
        choose("정여름");
        expect(select("서비스 기간 *")).toHaveTextContent("15일");
        expect(select("지역 *")).toHaveTextContent("남동구");
      });

      it("keeps an empty area of one recipient when a chip with an area is chosen and left", async () => {
        await openPrice();
        await pick("한봄");
        await addNumber("010-1234-5678");
        expect(select("지역 *")).not.toHaveTextContent("서구");
        edit("번호로 보낼 글");

        choose("한봄");
        await act(async () => {});
        choose("010-1234-5678");
        await act(async () => {});

        expect(select("지역 *")).not.toHaveTextContent("서구");
        expect(body().value).toBe("번호로 보낼 글");
        choose("한봄");
        await act(async () => {});
        expect(select("지역 *")).toHaveTextContent("서구");
        expect(body().value).toBe(HAN);
      });

      it("fills the table amounts of a recipient who is not shown when her table arrives late", async () => {
        loadedYears = [NOW];
        await openPrice();
        await pick("정여름");
        edit("표가 오기 전에 쓴 글");
        await pick("한봄");

        loadedYears = [NOW, NEXT];
        answerArrives();
        const requests = await send(2);

        expect(summaryOf(requests)).toEqual([request(jung, JUNG), request(han, HAN)]);
      });

      it("moves a recipient who is not shown to the year that arrives late", async () => {
        await openPrice();
        await pick("정여름");
        await pick("한봄");

        mockUseVoucherYears.mockReturnValue({ data: [NOW - 1, NOW] });
        answerArrives();
        const requests = await send(2);

        expect(summaryOf(requests)).toEqual([
          request(jung, `정여름|B가1형|15|5,100,000/4,100,000/1,000,000|${NAMDONG}`),
          request(han, HAN),
        ]);
      });

      it("neither marks red nor sends a recipient whose table is still loading", async () => {
        loadedYears = [NOW];
        loadingYears = [NEXT];
        await openPrice();
        await pick("정여름");
        await pick("한봄");
        await act(async () => {});

        expect(incomplete("정여름")).toBe(false);
        await pressSend();

        expect(duplicateChecks()).toHaveLength(0);
        expect(sentRequests()).toHaveLength(0);
        expectShown("정여름");

        loadingYears = [];
        answerArrives();
        choose("한봄");
        expect(incomplete("정여름")).toBe(true);
      });

      it("sends nothing while one of three lacks a value, and shows her", async () => {
        await openPrice();
        await pick("한봄");
        await pick("서겨울");
        await pick("정여름");
        await act(async () => {});

        expect(incomplete("서겨울")).toBe(true);
        expect(incomplete("한봄")).toBe(false);
        expect(chipButton("정여름")).not.toHaveTextContent("입력 필요");

        await pressSend();

        expect(duplicateChecks()).toHaveLength(0);
        expect(sentRequests()).toHaveLength(0);
        expectShown("서겨울");
        expect(chipButton("서겨울")).not.toHaveTextContent("입력 필요");
        expect(select("바우처 유형 *")).toHaveFocus();
        expect(document.getElementById("price-info-type-message")).toHaveTextContent("입력해 주세요");

        choose("한봄");
        expect(document.getElementById("price-info-type-message")).toBeEmptyDOMElement();
        choose("서겨울");
        await option("바우처 유형 *", "A통합-2형");
        await option("서비스 기간 *", "10일");
        await option("지역 *", "서구 · 농협은행 351-1268-7728-43");
        const requests = await send(3);

        expect(summaryOf(requests)).toEqual([
          request(han, HAN),
          request(untyped, `서겨울|A통합2형|10|2,196,000/1,734,000/462,000|${SEOGU}`),
          request(jung, JUNG),
        ]);
      });

      it.each([
        ["an emptied text", "", "본문을 입력해 주세요"],
        ["a text over the limit", "가".repeat(2001), "최대 2000자"],
      ])("sends nothing while a recipient who is not shown has %s", async (_label, text, reason) => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        choose("한봄");
        edit(text);
        choose("정여름");

        expect(incomplete("한봄")).toBe(true);
        await pressSend();

        expect(duplicateChecks()).toHaveLength(0);
        expect(sentRequests()).toHaveLength(0);
        expectShown("한봄");
        expect(document.getElementById("body-message")).toHaveTextContent(reason);
        expect(body()).toHaveFocus();
      });

      it("titles only the text that is long", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        edit("긴 글 ".repeat(20));
        choose("한봄");
        edit("짧은 글");

        const [short, long] = await send(2);

        expect(short).not.toHaveProperty("title");
        expect(long).toMatchObject({ title: "금액 및 계좌번호", message: "긴 글 ".repeat(20).trim() });
      });

      it("shows a remaining neighbour when the shown chip is removed, and nothing changes otherwise", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        await pick("윤가을");
        choose("정여름");
        edit("정여름 손글");

        removeChip("윤가을");
        expectShown("정여름");
        expect(body().value).toBe("정여름 손글");

        await pick("윤가을");
        choose("정여름");
        removeChip("정여름");

        expectShown("윤가을");
        expect(body().value).toBe(YOON);
        expect(textLabel()).toBe("메시지 본문 · 윤가을 님");
        removeChip("윤가을");
        expectShown("한봄");
        expect(body().value).toBe(HAN);

        await pick("정여름");
        await pick("윤가을");
        choose("한봄");
        removeChip("한봄");
        expectShown("정여름");
        await pick("한봄");
        choose("정여름");
        removeChip("윤가을");
        expectShown("정여름");
      });

      it("starts the same mother afresh after she was removed", async () => {
        await openPrice();
        await pick("윤가을");
        await pick("한봄");
        await option("바우처 연도 *", `${NEXT}년`);
        await option("서비스 기간 *", "15일");
        await option("지역 *", "남동구 · 농협은행 171777-52-129984");
        edit("손으로 고친 글");

        removeChip("한봄");
        await pick("한봄");

        expect(body().value).toBe(HAN);
        expect(select("바우처 연도 *")).toHaveTextContent(`${NOW}년`);
        const requests = await send(2);
        expect(summaryOf(requests)).toEqual([request(yoon, YOON), request(han, HAN)]);
      });

      it("drops the year chosen for a recipient with her chip", async () => {
        await openPrice();
        await pick("한봄");
        await option("바우처 연도 *", `${NEXT}년`);

        removeChip("한봄");

        expect(select("바우처 연도 *")).toHaveTextContent(`${NOW}년`);
      });

      it.each([
        ["before", true],
        ["after", false],
      ])("gives a name typed %s the number to the number's chip and leaves the client's text", async (_o, nameFirst) => {
        mockBranchTemplate("{{name}} 산모님 안내");
        mockUseAllClients.mockReturnValue({ data: [clientA], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        await pick("박서연");

        if (nameFirst) {
          type("홍길순");
          expect(body().value).toBe("박서연 산모님 안내");
          await addNumber("010-1234-5678", "홍길순");
        } else {
          await addNumber("010-1234-5678");
          type("홍");
          type("홍길순");
        }

        expect(body().value).toBe("홍길순 산모님 안내");
        expect(textLabel()).toBe("메시지 본문 · 홍길순 님");
        const requests = await send(2);
        expect(summaryOf(requests)).toEqual([
          request(clientA, "박서연 산모님 안내"),
          {
            receiver: "010-1234-5678", clientId: undefined, recipientName: "홍길순",
            message: "홍길순 산모님 안내",
          },
        ]);
      });

      it("labels a number chip without a name by its number, and never renames a named one", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await addNumber("010-1234-5678");
        expect(textLabel()).toBe("메시지 본문 · 010-1234-5678");
        type("홍길순");
        await addNumber("010-9999-0000");
        expect(nameBox()).toHaveValue("");

        choose("홍길순");
        type("김하나");

        expect(body().value).toBe("홍길순 산모님 안내");
        await addNumber("010-9999-0011", "김하나");
        expect(body().value).toBe("김하나 산모님 안내");
        choose("010-9999-0000");
        expect(body().value).toBe("{{name}} 산모님 안내");
      });

      it("leaves a number chip its name when the box is used again after another field", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await addNumber("010-1234-5678");
        type("홍길순");
        fireEvent.focus(body());

        type("김하나");

        expect(body().value).toBe("홍길순 산모님 안내");
        expect(textLabel()).toBe("메시지 본문 · 홍길순 님");
        await addNumber("010-9999-0000", "김하나");
        expect(body().value).toBe("김하나 산모님 안내");
      });

      it("takes letters typed only to search out of a number chip's name once a client is picked", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        mockUseAllClients.mockReturnValue({ data: [clientB], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        await addNumber("010-1234-5678");
        edit("번호에게 고친 글");

        await pick("이수빈");

        expect(chip("010-1234-5678")).toBeInTheDocument();
        expect(nameBox()).toHaveValue("");
        expect(body().value).toBe("이수빈 산모님 안내");
        choose("010-1234-5678");
        expect(body().value).toBe("번호에게 고친 글");
      });

      it("gives what was typed with no chip to the first chip, under the client's own values", async () => {
        mockBranchTemplate("{{name}}|{{address}}|{{memo}}");
        mockUseAllClients.mockReturnValue({ data: [clientA, clientB], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        fireEvent.change(field("address"), { target: { value: "직접 입력한 주소" } });
        fireEvent.change(field("memo"), { target: { value: "메모" } });

        await pick("박서연");
        await pick("이수빈");

        expect(body().value).toBe("이수빈|{{address}}|{{memo}}");
        choose("박서연");
        expect(body().value).toBe("박서연|인천 연수구 송도대로 1|메모");
        removeChip("박서연");
        removeChip("이수빈");
        fireEvent.change(field("address"), { target: { value: "직접 입력한 주소" } });
        await pick("이수빈");
        expect(body().value).toBe("이수빈|직접 입력한 주소|{{memo}}");
      });

      it("gives a typed number chosen on the price message what was chosen before it", async () => {
        await openPrice();
        await option("바우처 연도 *", `${NEXT}년`);
        await option("바우처 유형 *", "A통합-2형");
        await option("서비스 기간 *", "10일");

        await addNumber("010-1234-5678");

        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(screen.getByText("2,300,000")).toBeInTheDocument();
      });

      it("empties every hand edit on a template change and keeps everyone's values", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        edit("정여름 손글");
        choose("한봄");
        edit("한봄 손글");

        await selectTemplate("인사 메시지");
        await selectTemplate("금액 및 계좌번호");

        expect(body().value).toBe(HAN);
        choose("정여름");
        expect(body().value).toBe(JUNG);
      });

      async function twoWithEdits() {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
      }

      it("keeps an open duplicate confirmation while chips are chosen", async () => {
        mockDuplicateCheck.mockResolvedValue({ data: {
          checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash",
        } });
        await twoWithEdits();
        await pressSend();
        const dialog = await screen.findByRole("dialog");
        const checked = duplicateChecks();

        fireEvent.click(document.querySelector<HTMLElement>('[data-slot="recipient-chip-select"]')!);
        await act(async () => {});

        expect(screen.getByRole("dialog")).toBe(dialog);
        mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
          Promise.resolve(validSmsResponse(payload.receiver)));
        fireEvent.click(within(dialog).getByRole("button", { name: "확인 후 발송" }));
        await waitFor(() => expect(sentRequests()).toHaveLength(2));
        expect(sentRequests().map((sent) => sent.idempotencyKey))
          .toEqual(checked.map((sent) => sent.idempotencyKey));
        expect(summaryOf(sentRequests())).toEqual([request(han, HAN), request(jung, JUNG)]);
      });

      it.each([
        ["MESSAGE_SEND_PARTIAL", "PARTIALLY_APPLIED"],
        ["MESSAGE_SEND_UNCONFIRMED", "UNKNOWN"],
      ] as const)("replays the same requests after %s although other chips were chosen", async (code, outcome) => {
        await twoWithEdits();
        mockApiPost.mockResolvedValueOnce(validSmsResponse("010-3131-0000"))
          .mockRejectedValueOnce(smsProblem(code, outcome));
        await pressSend();
        await waitFor(() => expect(sentRequests()).toHaveLength(2));
        const sendButton = screen.getByRole("button", { name: "즉시 발송" });
        await waitFor(() => expect(sendButton).toBeEnabled());
        const first = sentRequests();

        choose("한봄");
        choose("정여름");
        choose("한봄");
        await act(async () => {});

        expect(sendButton).toBeEnabled();
        mockApiPost.mockResolvedValueOnce(validSmsResponse("010-3232-0000"));
        fireEvent.click(sendButton);
        await waitFor(() => expect(sentRequests()).toHaveLength(3));
        expect(sentRequests()[2]).toEqual(first[1]);
      });

      it("locks a changed text after a partial success, whoever is shown", async () => {
        await twoWithEdits();
        mockApiPost.mockResolvedValueOnce(validSmsResponse("010-3131-0000"))
          .mockRejectedValueOnce(smsProblem("MESSAGE_SEND_PARTIAL", "PARTIALLY_APPLIED"));
        await pressSend();
        const sendButton = screen.getByRole("button", { name: "즉시 발송" });
        await waitFor(() => expect(sendButton).toBeEnabled());

        choose("한봄");
        edit("나중에 고친 글");
        choose("정여름");

        expect(sendButton).toBeDisabled();
      });

      it("keeps one free-form text for all, sent once, with chips that cannot be chosen", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        await selectTemplate("직접 작성");

        expect(document.querySelectorAll('[data-slot="recipient-chip-select"]')).toHaveLength(0);
        expect(textLabel()).toBe("메시지 본문");
        edit("모두에게 같은 글");
        const [only] = await send(1);

        expect(only).toMatchObject({ receiver: "010-3131-0000,010-3232-0000", message: "모두에게 같은 글" });
        expect(only).not.toHaveProperty("clientId");
      });

      it("returns from the service end notice with each recipient's own text", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");

        await selectTemplate("서비스 종료 안내");
        await act(async () => {});
        expect(screen.queryByText(", 입력 필요")).not.toBeInTheDocument();
        choose("한봄");
        await act(async () => {});
        await selectTemplate("금액 및 계좌번호");

        expect(body().value).toBe(HAN);
        choose("정여름");
        expect(body().value).toBe(JUNG);
      });

      it("gives what was typed before the link client arrived to her chip, under her own name", async () => {
        mockBranchTemplate("{{name}} 산모님 {{memo}}");
        mockSearchParams = new URLSearchParams({ clientId: "31" });
        mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
        view = renderPage();
        await selectTemplate("지점 안내");
        type("홍길순");
        fireEvent.change(field("memo"), { target: { value: "메모" } });

        mockUseAllClients.mockReturnValue({ data: [han], isLoading: false });
        answerArrives();

        await waitFor(() => expect(chip("한봄")).toBeInTheDocument());
        expect(body().value).toBe("한봄 산모님 메모");
      });

      it("empties the name box and the name when the number chip being named is removed", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await addNumber("010-1234-5678");
        type("홍길순");

        removeChip("홍길순");

        expect(nameBox()).toHaveValue("");
        expect(body().value).toBe("{{name}} 산모님 안내");
      });

      it("empties the name box when another chip is chosen", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("한봄");
        await addNumber("010-1234-5678");
        type("홍길순");

        choose("한봄");

        expect(nameBox()).toHaveValue("");
        expect(body().value).toBe("한봄 산모님 안내");
      });

      it("gives a typed name to the first new number when an earlier one is already a chip", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("한봄");
        type("홍길순");

        await addNumber("010-3131-0000,010-9999-0000", "홍길순");

        expect(body().value).toBe("홍길순 산모님 안내");
      });

      it("drops a value typed with no chip when the picked client has her own of it", async () => {
        mockBranchTemplate("{{name}}|{{address}}");
        mockUseAllClients.mockReturnValue({ data: [clientA, clientB], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        fireEvent.change(field("address"), { target: { value: "직접 입력한 주소" } });
        await selectTemplate("서비스 안내");

        await pick("박서연");
        await selectTemplate("지점 안내");

        expect(body().value).toBe("박서연|{{address}}");
      });

      it("gives nothing of a removed chip to the next one while other chips stay", async () => {
        mockBranchTemplate("{{name}}|{{memo}}");
        mockUseAllClients.mockReturnValue({ data: [clientA, clientC], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        await pick("박서연");
        fireEvent.change(field("memo"), { target: { value: "메모" } });
        await pick("최다온");

        removeChip("박서연");
        await pick("박서연");

        expect(body().value).toBe("박서연|{{memo}}");
      });

      const clientD: Client = { ...clientB, id: 10, name: "정하늘", phone: "01055556666" };

      it.each(["a typed number", "a client"])(
        "lets nothing entered on the removed chip of %s reach the next client",
        async (kind) => {
          mockSheetTemplate();
          mockUseAllClients.mockReturnValue({ data: [clientB, clientD], isLoading: false });
          renderPage();
          await selectTemplate("서비스 안내");
          if (kind === "a typed number") {
            await addNumber("010-1234-5678");
            type("홍길순");
          } else {
            await pick("정하늘");
          }
          fireEvent.change(field("address"), { target: { value: "홍길순네 주소" } });
          fireEvent.change(field("memo"), { target: { value: "홍길순 메모" } });

          removeChip(kind === "a typed number" ? "홍길순" : "정하늘");
          await pick("이수빈");

          expect(body().value).toBe(sheetText(B_SHEET));
          const [request] = await send(1);
          expect(request).toMatchObject({ clientId: 8, message: sheetText(B_SHEET) });
        },
      );

      it("lets no type or period chosen on a removed number chip price the next client", async () => {
        await openPrice();
        await addNumber("010-1234-5678");
        await option("바우처 유형 *", "A통합-2형");
        await option("서비스 기간 *", "15일");

        removeChip("010-1234-5678");
        await pick("서겨울");
        await pressSend();

        expect(body().value).not.toContain("2,848,000");
        expect(duplicateChecks()).toHaveLength(0);
        expect(sentRequests()).toHaveLength(0);
        expect(document.getElementById("price-info-type-message")).toHaveTextContent("입력해 주세요");
      });

      it("keeps a changed period and its amounts when the mother is picked again on the service end notice", async () => {
        prepareFor(yoon);
        await openPrice();
        await pick("윤가을");
        await option("서비스 기간 *", "10일");
        const tenDays = `윤가을|A통합2형|10|2,196,000/1,734,000/462,000|${SEOGU}`;
        expect(body().value).toBe(tenDays);

        await selectTemplate("서비스 종료 안내");
        await pick("윤가을");
        await act(async () => {});
        await selectTemplate("금액 및 계좌번호");

        expect(body().value).toBe(tenDays);
        const requests = await send(1);
        expect(summaryOf(requests)).toEqual([request(yoon, tenDays)]);
      });

      it.each(["a tap", "a refused send", "a removal"])(
        "empties the name box when %s shows a number chip without a name",
        async (path) => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await addNumber("010-1234-5678");
          await pick("한봄");
          type("홍");

          if (path === "a tap") choose("010-1234-5678");
          else if (path === "a removal") removeChip("한봄");
          else await pressSend();

          expectShown("010-1234-5678");
          expect(nameBox()).toHaveValue("");
          expect(body().value).toBe("{{name}} 산모님 안내");
          expect(sentRequests()).toHaveLength(0);
        },
      );

      it.each(["a tap", "a removal"])(
        "keeps letters typed for a next recipient when %s shows a chip that has a name",
        async (path) => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await addNumber("010-1234-5678");
          type("김하나");
          // Another number takes the box, so the first one keeps its name.
          await addNumber("010-9999-0000");
          await pick("한봄");
          await pick("정여름");
          type("홍");

          if (path === "a tap") choose("김하나");
          else removeChip("정여름");

          expect(nameBox()).toHaveValue("홍");
        },
      );

      it("keeps letters typed for a next recipient when a chip that is not shown is removed", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("한봄");
        await addNumber("010-1234-5678");
        await pick("정여름");
        type("홍");

        removeChip("한봄");

        expectShown("정여름");
        expect(nameBox()).toHaveValue("홍");
      });

      // Her record changes while the screen stays open, and she is picked again on the notice.
      async function repickOnNotice(changed: Client, name = changed.name) {
        mockUseAllClients.mockReturnValue({ data: [changed], isLoading: false });
        answerArrives();
        await selectTemplate("서비스 종료 안내");
        await pick(name);
        await act(async () => {});
        await selectTemplate("금액 및 계좌번호");
      }
      const hanNextYear: Client = {
        ...han, startDate: `${NEXT}-03-02T00:00:00.000Z`, endDate: `${NEXT}-03-13T00:00:00.000Z`,
      };

      it("follows a new start year of the record when a mother is picked again, keeping what staff chose", async () => {
        prepareFor(han);
        await openPrice();
        await pick("한봄");
        await option("서비스 기간 *", "15일");
        await option("지역 *", "남동구 · 농협은행 171777-52-129984");

        await repickOnNotice(hanNextYear);

        const text = `한봄|A통합2형|15|3,000,000/2,200,000/800,000|${NAMDONG}`;
        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(body().value).toBe(text);
        const requests = await send(1);
        expect(summaryOf(requests)).toEqual([request(hanNextYear, text)]);
      });

      it("keeps a year chosen by hand when a mother is picked again", async () => {
        prepareFor(han);
        await openPrice();
        await pick("한봄");
        await option("바우처 연도 *", `${NEXT}년`);
        await option("서비스 기간 *", "15일");

        await repickOnNotice(han);

        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(body().value).toBe(`한봄|A통합2형|15|3,000,000/2,200,000/800,000|${SEOGU}`);
      });

      it("takes a new name of the record when a mother is picked again, before her link is prepared", async () => {
        mockApiPost.mockImplementation(() => new Promise(() => {}));
        await openPrice();
        await pick("한봄");

        await repickOnNotice({ ...han, name: "한여울" });

        const text = HAN.replace("한봄", "한여울");
        expect(body().value).toBe(text);
        const requests = await send(1);
        expect(summaryOf(requests)).toEqual([request({ ...han, name: "한여울" }, text)]);
      });

      const slot = (id: string) => document.getElementById(`${id}-message`);
      const expectReasonAt = (id: string) => {
        for (const other of ["price-info-type", "price-info-duration", "price-info-bank-account", "price-info-year"]) {
          if (other === id) expect(slot(other)).not.toBeEmptyDOMElement();
          else expect(slot(other)).toBeEmptyDOMElement();
        }
      };

      it.each(["has no rows", "failed", "is still loading"])(
        "puts the reason and the focus on the year when the table of a recipient who is not shown %s",
        async (state) => {
          loadedYears = [NOW];
          if (state === "is still loading") loadingYears = [NEXT];
          if (state === "failed") {
            const answer = mockUseVoucherPriceInfos.getMockImplementation()!;
            mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => (
              year === NEXT && !loadedYears.includes(NEXT)
                ? { data: undefined, isLoading: false }
                : answer(type, year)
            ));
          }
          await openPrice();
          await pick("정여름");
          await pick("한봄");

          await pressSend();

          expect(duplicateChecks()).toHaveLength(0);
          expect(sentRequests()).toHaveLength(0);
          expectShown("정여름");
          expect(select("바우처 연도 *")).toHaveFocus();
          expect(slot("price-info-year")).toHaveTextContent("연도를 확인해 주세요");
          expectReasonAt("price-info-year");

          loadedYears = [NOW, NEXT];
          loadingYears = [];
          answerArrives();
          expect(slot("price-info-year")).toBeEmptyDOMElement();
          const requests = await send(2);
          expect(summaryOf(requests)).toEqual([request(jung, JUNG), request(han, HAN)]);
        },
      );

      it("asks for the account above the year when both are missing", async () => {
        loadedYears = [NOW];
        mockUseAllClients.mockReturnValue({ data: [{ ...jung, areaId: null }], isLoading: false });
        await openPrice();
        await pick("정여름");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(select("지역 *")).toHaveFocus();
        expectReasonAt("price-info-bank-account");
      });

      it("keeps the reason at the period when the table has rows but none for her period", async () => {
        mockUseAllClients.mockReturnValue({ data: [{ ...jung, duration: 20 }], isLoading: false });
        await openPrice();
        await pick("정여름");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(select("서비스 기간 *")).toHaveFocus();
        expectReasonAt("price-info-duration");
      });

      it("keeps the reason at the amount field on a template that is not the price message", async () => {
        mockBranchTemplate("{{name}}|{{type}}|{{duration}}|{{fullPrice}}");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("정여름");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(field("fullPrice")).toHaveFocus();
        expect(slot("template-variable-fullPrice")).toHaveTextContent("입력해 주세요");
      });

      it.each([
        ["duration", "voucher type", { type: null }],
        ["year", "period", { duration: null }],
      ])("puts the reason at the %s when there is no table and her %s is empty", async (slotName, _label, over) => {
        const base = mockUseSystemTemplate.getMockImplementation()!;
        mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
          ? {
            data: {
              id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
              content: "{{name}}|{{fullPrice}}", requiredVariables: [], customVariables: [],
              updatedAt: "2026-06-04T00:00:00.000Z",
            },
          }
          : base(key));
        loadedYears = [];
        mockUseAllClients.mockReturnValue({ data: [{ ...jung, ...over }], isLoading: false });
        await openPrice();
        await pick("정여름");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expectReasonAt(`price-info-${slotName}`);
      });

      it("names the year while a year chosen by hand has no table, and the period once it has one", async () => {
        loadedYears = [NOW];
        mockUseAllClients.mockReturnValue({
          data: [{ ...jung, startDate: han.startDate, endDate: han.endDate }], isLoading: false,
        });
        await openPrice();
        await pick("정여름");
        await option("바우처 연도 *", `${NEXT}년`);

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(select("서비스 기간 *")).toBeDisabled();
        expect(select("바우처 연도 *")).toHaveFocus();
        expect(slot("price-info-year")).toHaveTextContent("연도를 확인해 주세요");
        expectReasonAt("price-info-year");

        await option("바우처 연도 *", `${NOW}년`);

        expect(select("서비스 기간 *")).toBeEnabled();
        expect(slot("price-info-duration")).toHaveTextContent("입력해 주세요");
        expectReasonAt("price-info-duration");
        await pressSend();
        expect(select("서비스 기간 *")).toHaveFocus();
        expect(sentRequests()).toHaveLength(0);
      });

      // The server lists the price message's variables in this order.
      const serverOrderPriceTemplate = (extra: string[] = []) => {
        const base = mockUseSystemTemplate.getMockImplementation()!;
        const keys = ["name", "weeks", "duration", "type", "fullPrice", "grant", "actualPrice", "accNum"];
        const toVariable = (variable: string) => ({ key: variable, label: variable, type: "string", required: true });
        mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
          ? {
            data: {
              id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
              content: [CONTENT, ...extra.map((variable) => `{{${variable}}}`)].join("|"),
              requiredVariables: keys.map(toVariable),
              customVariables: extra.map(toVariable), updatedAt: "2026-06-04T00:00:00.000Z",
            },
          }
          : base(key));
      };

      it.each([
        ["the voucher type", [], () => select("바우처 유형 *"), "price-info-type-message"],
        ["a field above the voucher type", ["memo"], () => field("memo"), "template-variable-memo-message"],
      ])("puts the reason and the focus on %s when it is the first empty field on screen", async (
        _label, extra, target, messageId,
      ) => {
        serverOrderPriceTemplate(extra);
        await openPrice();
        await pick("서겨울");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(target()).toHaveFocus();
        expect(document.getElementById(messageId)).toHaveTextContent("입력해 주세요");
        expect(document.getElementById("price-info-duration-message")).toBeEmptyDOMElement();
      });

      const prepareFor = (client: Client) => mockApiPost.mockImplementation((url: string) => Promise.resolve(
        url === "/receipt-links/prepare"
          ? { data: {
            clientId: client.id, clientName: client.name, recipientPhone: client.phone,
            documentId: `doc-${client.id}`, receiptUrl: `https://m.admin.babyjamjam.com/receipt/r-${client.id}`,
            expiresAt: "2026-09-24T00:00:00.000Z",
          } }
          : validSmsResponse(),
      ));

      it.each(["another was removed", "the service end notice was opened for her"])(
        "prices the recipient who stays by her own service year after %s",
        async (path) => {
          await openPrice();
          await pick("정여름");
          await pick("한봄");
          removeChip("한봄");
          if (path !== "another was removed") {
            prepareFor(jung);
            await selectTemplate("서비스 종료 안내");
            await waitFor(() => expect(body().value).toContain("receipt/r-32"));
            await selectTemplate("금액 및 계좌번호");
          }

          expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
          expect(body().value).toBe(JUNG);
          await option("서비스 기간 *", "10일");
          const [sent] = await send(1);

          expect(summaryOf([sent!])).toEqual([request(
            jung, `정여름|B가1형|10|4,300,000/3,200,000/1,100,000|${NAMDONG}`,
          )]);
        },
      );

      it("prices the client of the link by her own service year after another was removed", async () => {
        mockSearchParams = new URLSearchParams({ clientId: "32", template: "PRICE_INFO" });
        renderPage();
        await waitFor(() => expect(chip("정여름")).toBeInTheDocument());
        await pick("한봄");
        removeChip("한봄");

        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        await option("바우처 유형 *", "B가-1형");
        await option("서비스 기간 *", "15일");
        await option("지역 *", "남동구 · 농협은행 171777-52-129984");
        const [sent] = await send(1);

        expect(summaryOf([sent!])).toEqual([request(jung, JUNG)]);
      });

      it("takes all three stored amounts of a client, whatever the template uses", async () => {
        mockUseBranchTemplates.mockReturnValue([
          { id: "t1", name: "지점 안내", content: "{{name}} {{fullPrice}}" },
          { id: "t2", name: "지점 정산", content: "{{name}} {{fullPrice}}/{{grant}}/{{actualPrice}}" },
        ]);
        renderPage();
        await selectTemplate("지점 안내");
        await pick("윤가을");

        await selectTemplate("금액 및 계좌번호");
        expect(body().value).toContain("|2,000,000/1,500,000/500,000|");
        await selectTemplate("지점 정산");
        const requests = await send(1);

        expect(summaryOf(requests)).toEqual([request(yoon, "윤가을 2,000,000/1,500,000/500,000")]);
      });
    });
  });
});
