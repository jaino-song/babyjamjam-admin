import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { templateQueryKeys } from "@/hooks/use-message-templates";
import NewMessagePage from "../page";

const mockApiPost = jest.fn();
const mockDuplicateCheck = jest.fn();
let mockBranchId = "branch-a";
const mockUseSystemTemplate = jest.fn();
const mockUseMessageTemplates = jest.fn();
const mockUseSystemTemplates = jest.fn();
let mockSearchParams = new URLSearchParams();

const SYSTEM_TEMPLATE_KEYS = [
  "GREETING",
  "INFO",
  "PRICE_INFO",
  "REMINDER",
  "SERVICE_INFO",
  "SURVEY",
  "THANKS",
  "CONTRACT_REMINDER",
] as const;

type TemplateQuery = {
  branchId: string | null;
  data: {
    id: string;
    templateKey: string;
    name: string;
    content: string;
    requiredVariables: [];
    customVariables: [];
    updatedAt: string;
  } | undefined;
  isError: boolean;
  isFetching: boolean;
  isLoading: boolean;
  isSuccess: boolean;
};

const templateQueries: Record<string, TemplateQuery> = {};

function readyTemplate(key: string, content: string, branchId = "branch-a"): TemplateQuery {
  return {
    branchId,
    data: {
      id: `${key}-${branchId}`,
      templateKey: key,
      name: `${key} 지점 템플릿`,
      content,
      requiredVariables: [],
      customVariables: [],
      updatedAt: "2026-09-13T00:00:00.000Z",
    },
    isError: false,
    isFetching: false,
    isLoading: false,
    isSuccess: true,
  };
}

function pendingTemplate(branchId = "branch-a"): TemplateQuery {
  return {
    branchId,
    data: undefined,
    isError: false,
    isFetching: true,
    isLoading: true,
    isSuccess: false,
  };
}

function failedTemplate(branchId = "branch-a"): TemplateQuery {
  return {
    branchId,
    data: undefined,
    isError: true,
    isFetching: false,
    isLoading: false,
    isSuccess: false,
  };
}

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
});

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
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

jest.mock("@/features/system-templates/hooks", () => ({
  useSystemTemplate: (key: string) => mockUseSystemTemplate(key),
  useSystemTemplates: () => mockUseSystemTemplates(),
}));

jest.mock("@/hooks/use-message-templates", () => ({
  ...jest.requireActual("@/hooks/use-message-templates"),
  useMessageTemplates: () => mockUseMessageTemplates(),
}));

jest.mock("@/hooks/useClients", () => ({
  useAllClients: () => ({ data: [], isLoading: false }),
}));

jest.mock("@/hooks", () => ({
  useBankAccountInfos: () => ({ data: [], isLoading: false }),
  useVoucherPriceInfos: () => ({ data: [], isLoading: false }),
}));

jest.mock("@/lib/api/client", () => ({
  api: {
    post: jest.fn((url: string, payload: unknown, config: unknown) => url === "/message-deliveries/sms/duplicate-check"
      ? mockDuplicateCheck(url, payload, config)
      : mockApiPost(url, payload, config)),
  },
}));

jest.mock("@/app/(shell)/messages/MessagesPermissionGuard", () => ({
  useMessagesPermissionGuard: () => ({
    isLoading: false,
    needsSenderApproval: false,
  }),
}));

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

async function addManualRecipient() {
  const receiverInput = screen.getByLabelText(/휴대 전화번호/);
  fireEvent.focus(receiverInput);
  fireEvent.change(receiverInput, { target: { value: "010-1234-5678" } });
  fireEvent.keyDown(receiverInput, { key: "Enter" });

  await waitFor(() => {
    expect(screen.getByRole("button", { name: /수신자 제거/ })).toBeInTheDocument();
  });
}

// Presses the real send button: it is always pressable, and a blocked send
// shows its reason in the field's slot instead of leaving a dead button.
function submitForm() {
  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockBranchId = "branch-a";
  mockDuplicateCheck.mockResolvedValue({ data: {
    checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current",
  } });
  mockSearchParams = new URLSearchParams();
  mockUseMessageTemplates.mockReturnValue({ data: [] });
  mockUseSystemTemplates.mockReturnValue({ data: [], isSuccess: true, isLoading: false, isFetching: false, isError: false });
  SYSTEM_TEMPLATE_KEYS.forEach((key) => {
    templateQueries[key] = readyTemplate(key, `${key} 기본 문구`);
  });
  mockUseSystemTemplate.mockImplementation((key: string) => templateQueries[key]);
  mockApiPost.mockResolvedValue({
    data: {
      provider: "aligo_sms", triggerType: "immediate",
      request: { receiver: "010-1234-5678", msgType: "SMS", testMode: false },
      result: { resultCode: 1, message: "accepted", successCount: 1, errorCount: 0 },
    },
  });
});

describe("messages/new branch template readiness", () => {
  it.each(["CONTRACT_GUIDE", "MATERNAL_NOTICE", "PROVIDER_NOTICE", "SERVICE_RECORD_REMINDER", "SERVICE_RECORD_MISSED_DATES"])(
    "explains unsupported %s after an owner saves a body without posting", (key) => {
      mockUseSystemTemplates.mockReturnValue({ data: [{ templateKey: key, name: key, content: "owner saved body", requiredVariables: [], customVariables: [] }], isSuccess: true });
      mockSearchParams = new URLSearchParams({ template: key, body: "owner saved body" });
      renderPage();
      expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
      submitForm();
      expect(document.getElementById("template-select-message")).toHaveTextContent("이 템플릿은 직접 발송할 수 없습니다.");
      expect(document.getElementById("template-select-message")).not.toHaveTextContent("불러오는 중");
      expect(mockApiPost).not.toHaveBeenCalled();
      expect(mockDuplicateCheck).not.toHaveBeenCalled();
    },
  );

  it("explains an unknown deep link instead of sending its supplied body as direct composing", () => {
    mockSearchParams = new URLSearchParams({ template: "UNKNOWN_TEMPLATE", body: "deep link body" });
    renderPage();
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    submitForm();
    expect(document.getElementById("template-select-message")).toHaveTextContent("이 템플릿은 직접 발송할 수 없습니다.");
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).not.toHaveBeenCalled();
  });

  it("keeps service-record preparation guidance visible after pressing send", () => {
    mockUseSystemTemplates.mockReturnValue({ data: [{ templateKey: "SERVICE_RECORD_LINK", name: "제공기록지 작성 요청", content: "stored link body", requiredVariables: [], customVariables: [] }], isSuccess: true });
    mockSearchParams = new URLSearchParams({ template: "SERVICE_RECORD_LINK", body: "stored link body" });
    renderPage();
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    submitForm();
    expect(document.getElementById("template-select-message")).toHaveTextContent("기록지 화면에서 보내 주세요");
    expect(document.getElementById("template-select-message")).not.toHaveTextContent("불러오는 중");
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).not.toHaveBeenCalled();
  });

  it("waits, instead of calling the choice unsupported, for a user-template deep link while its list is loading", () => {
    mockUseMessageTemplates.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    mockSearchParams = new URLSearchParams({ template: "branch-template-1", body: "supplied custom body" });
    renderPage();
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    submitForm();
    expect(document.getElementById("template-select-message")).toHaveTextContent("템플릿을 불러오는 중이에요");
    expect(document.getElementById("template-select-message")).not.toHaveTextContent("직접 발송할 수 없습니다");
    // What was supplied with the link stays; only the template's own name and body wait.
    expect(screen.getByLabelText("메시지 본문")).toHaveValue("supplied custom body");
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).not.toHaveBeenCalled();
  });

  it("shows a recoverable explanation for a user-template deep link after its list failed", () => {
    mockUseMessageTemplates.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    mockSearchParams = new URLSearchParams({ template: "branch-template-1", body: "supplied custom body" });
    renderPage();
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    submitForm();
    expect(document.getElementById("template-select-message")).toHaveTextContent("이 템플릿은 직접 발송할 수 없습니다.");
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).not.toHaveBeenCalled();
  });

  it("uses the server names, order and groups in the compose selector and disables create-only entries", async () => {
    mockUseSystemTemplates.mockReturnValue({ data: [
      { templateKey: "GREETING", name: "첫 인사", group: "mother", groupLabel: "산모 대상", content: "stored" },
      { templateKey: "CONTRACT_GUIDE", name: "계약서 작성 안내", group: "mother", groupLabel: "산모 대상", content: "" },
      { templateKey: "PROVIDER_NOTICE", name: "제공인력 안내문", group: "provider", groupLabel: "제공인력 대상", content: "" },
    ], isSuccess: true });
    renderPage();
    fireEvent.keyDown(screen.getByRole("combobox", { name: /템플릿 선택/ }), { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByRole("option", { name: "첫 인사" })).toBeInTheDocument());
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["첫 인사", "계약서 작성 안내", "제공인력 안내문", "직접 작성"]);
    expect(screen.getByRole("option", { name: "계약서 작성 안내" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: "제공인력 안내문" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("산모 대상")).toBeInTheDocument();
    expect(screen.getByText("제공인력 대상")).toBeInTheDocument();
  });

  it("blocks sending until the current branch template query resolves", async () => {
    templateQueries.GREETING = pendingTemplate();
    const view = renderPage();

    await addManualRecipient();

    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    submitForm();

    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).not.toHaveBeenCalled();
    // The problem belongs to the template field, so it shows in that field's label-row slot.
    expect(document.getElementById("template-select-message")).toHaveTextContent("템플릿을 불러오는 중이에요");

    templateQueries.GREETING = readyTemplate("GREETING", "branch-a 맞춤 인사");
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <NewMessagePage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("메시지 본문")).toHaveValue("branch-a 맞춤 인사");
      expect(document.getElementById("template-select-message")).toBeEmptyDOMElement();
    });
  });

  it("blocks the mutation after a branch template query fails", async () => {
    templateQueries.GREETING = failedTemplate();
    renderPage();

    await addManualRecipient();
    submitForm();

    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).not.toHaveBeenCalled();
    // The problem belongs to the template field, so it shows in that field's label-row slot.
    expect(document.getElementById("template-select-message")).toHaveTextContent("템플릿을 불러오는 중이에요");
  });

  it("sends the loaded branch customization once readiness succeeds", async () => {
    templateQueries.GREETING = readyTemplate("GREETING", "branch-a 맞춤 인사");
    renderPage();

    await addManualRecipient();
    expect(screen.getByLabelText("메시지 본문")).toHaveValue("branch-a 맞춤 인사");
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({
          receiver: "010-1234-5678",
          message: "branch-a 맞춤 인사",
        }),
        { params: { expectedBranchId: "branch-a" } },
      );
    });
  });

  it("does not send stale branch content while the next branch template is fetching", async () => {
    templateQueries.GREETING = readyTemplate("GREETING", "branch-a 맞춤 인사");
    const view = renderPage();
    await addManualRecipient();
    expect(screen.getByLabelText("메시지 본문")).toHaveValue("branch-a 맞춤 인사");

    mockBranchId = "branch-b";
    templateQueries.GREETING = {
      ...readyTemplate("GREETING", "branch-a 맞춤 인사", "branch-b"),
      isFetching: true,
      isLoading: true,
      isSuccess: false,
    };
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <NewMessagePage />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    submitForm();
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(mockDuplicateCheck).not.toHaveBeenCalled();
    expect(document.getElementById("template-select-message")).toHaveTextContent("템플릿을 불러오는 중이에요");

    templateQueries.GREETING = readyTemplate("GREETING", "branch-b 맞춤 인사", "branch-b");
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <NewMessagePage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("메시지 본문")).toHaveValue("branch-b 맞춤 인사");
      expect(document.getElementById("template-select-message")).toBeEmptyDOMElement();
    });
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({ message: "branch-b 맞춤 인사" }),
        { params: { expectedBranchId: "branch-b" } },
      );
    });
  });

  it("keeps direct custom composing available while branch templates are unavailable", async () => {
    SYSTEM_TEMPLATE_KEYS.forEach((key) => {
      templateQueries[key] = pendingTemplate();
    });
    mockSearchParams = new URLSearchParams({ template: "__custom__", body: "직접 작성한 본문" });
    renderPage();

    await addManualRecipient();
    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        "/message-deliveries/sms",
        expect.objectContaining({ message: "직접 작성한 본문" }),
        { params: { expectedBranchId: "branch-a" } },
      );
    });
  });

  it("does not read the branch template list cache when no request uses a branch template", async () => {
    const getQueryState = jest.spyOn(QueryClient.prototype, "getQueryState");
    try {
      mockSearchParams = new URLSearchParams({ template: "__custom__", body: "직접 작성한 본문" });
      renderPage();

      await addManualRecipient();
      fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));

      await waitFor(() => {
        expect(mockApiPost).toHaveBeenCalledWith(
          "/message-deliveries/sms",
          expect.objectContaining({ message: "직접 작성한 본문" }),
          { params: { expectedBranchId: "branch-a" } },
        );
      });
      expect(getQueryState).not.toHaveBeenCalledWith(templateQueryKeys.lists());
    } finally {
      getQueryState.mockRestore();
    }
  });
});
