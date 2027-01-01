import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createProblemDetails } from "@babyjamjam/shared";

import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";

import NewMessagePage from "./page";

// Jest gives each entry file its own module registry and mock state.
const mockRoute = { branchId: "branch-a", searchParams: new URLSearchParams() };
const FORM_CARD_CONTENT =
  "mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content";
const mockApiPost = jest.fn();
const mockDuplicateCheck = jest.fn();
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
  useSearchParams: () => mockRoute.searchParams,
  usePathname: () => "/messages/new",
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "user-1", role: "user", branchRole: "manager", branchId: mockRoute.branchId },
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
  await findOpenSelectOption("인사 메시지");
}

function findOpenSelectOption(name: string) {
  // The active listbox is portalled. Other selects also render native options in the form.
  return waitFor(() => within(screen.getByRole("listbox")).getByRole("option", { name }));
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

// Register this hook inside each entry's NewMessagePage describe.
function installMessagePageDefaults(): void {
  beforeEach(() => {
    mockRoute.branchId = "branch-a";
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
    mockRoute.searchParams = new URLSearchParams();
  });
}

export {
  findOpenSelectOption,
  NewMessagePage,
  api,
  installMessagePageDefaults,
  mockRoute,
  FORM_CARD_CONTENT,
  mockApiPost,
  mockDuplicateCheck,
  mockPush,
  mockUseAllClients,
  mockUseSystemTemplate,
  mockUseSystemTemplates,
  mockUseBranchTemplates,
  mockGetMessageSenderApproval,
  mockUseBankAccountInfos,
  mockUseVoucherPriceInfos,
  mockUseVoucherYears,
  mockUseMessagesPermissionGuard,
  mockClipboardWriteText,
  mockClients,
  typist,
  renderPage,
  receiverSlot,
  addManualRecipient,
  openTemplateSelect,
  receiptLinkPreparation,
  renderPreparedServiceEndNotice,
  mockReceiptLinkSendFailure,
  validSmsResponse,
  smsProblem,
};
