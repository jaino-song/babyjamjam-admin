import type {
  MessageAutomationPoliciesResponse,
  MessageAutomationPolicyConfigResponse,
  MessageSenderApprovalResponse,
} from "@babyjamjam/shared/types/message";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { settingsApi } from "@/services/api";

import { MessagesSettingsPage } from "../MessagesSettingsPage";

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockToast = jest.fn();
const mockUpdateBranchActivation = jest.fn();
let mockSearchParams = new URLSearchParams();
const DEFAULT_TRIGGER_RULES = [{ id: "system:service_record_link", isActive: true }];
let mockTriggerRules: Array<{ id: string; isActive: boolean; templateKey?: string }> = DEFAULT_TRIGGER_RULES;

const CONFIG: MessageAutomationPolicyConfigResponse = {
  version: "v1", permissions: { canRead: true, canWrite: true }, warnings: [],
  configuration: { schemaVersion: 1, dispatchCheckIntervalMinutes: 5, defaultRuleSendTime: "09:00", triggerRetryIntervalMinutes: 5, processingReclaimMinutes: 10, smsRetryIntervalMinutes: 5, pastExpiryHours: 72, pastSendIntervalMinutes: 5, pastRuleOrder: [], duplicateWindowHours: 72, quietHours: { enabled: false, start: "21:00", end: "08:00", recipientGroups: ["CLIENT"], action: "DEFER", timezone: "Asia/Seoul" } },
};

const APPROVED: MessageSenderApprovalResponse = {
  approvalStatus: "approved",
  isApproved: true,
  canRequest: true,
  requestedAt: "2026-08-01T00:00:00.000Z",
  approvedAt: "2026-08-02T00:00:00.000Z",
};

const UNAPPROVED: MessageSenderApprovalResponse = {
  approvalStatus: "not_requested",
  isApproved: false,
  canRequest: true,
  requestedAt: null,
  approvedAt: null,
};

const POLICIES: MessageAutomationPoliciesResponse = {
  policies: [
    {
      id: "trigger-dispatch",
      title: "자동 전송 실행",
      description: "등록된 자동 전송 규칙을 실행합니다.",
      active: true,
      requiresApproval: true,
      rows: [
        { id: "target", label: "전송 대상", value: "승인된 자동 전송 규칙" },
        { id: "schedule", label: "실행 시점", value: "설정된 예약 시각" },
        { id: "status", label: "상태", value: "활성" },
      ],
    },
    {
      id: "trigger-job-retry",
      title: "자동 전송 재시도",
      description: "실패한 자동 전송을 다시 시도합니다.",
      active: true,
      requiresApproval: true,
      rows: [
        { id: "attempts", label: "재시도 횟수", value: "3회" },
        { id: "interval", label: "재시도 간격", value: "5분" },
        { id: "target", label: "대상", value: "실패한 메시지" },
        { id: "status", label: "상태", value: "활성" },
      ],
    },
    {
      id: "sms-retry",
      title: "SMS 재시도",
      description: "실패한 SMS를 재시도합니다.",
      active: false,
      requiresApproval: true,
      rows: [
        { id: "attempts", label: "재시도 횟수", value: "1회" },
        { id: "channel", label: "채널", value: "SMS" },
        { id: "status", label: "상태", value: "비활성" },
      ],
    },
    {
      id: "past-trigger",
      title: "지난 자동 전송 처리",
      description: "지나간 자동 전송의 처리 방식을 관리합니다.",
      active: true,
      requiresApproval: true,
      rows: [
        { id: "behavior", label: "동작", value: "순차 발송" },
        { id: "interval", label: "간격", value: "5분" },
        { id: "order", label: "순서", value: "규칙 순서" },
        { id: "status", label: "상태", value: "활성" },
      ],
    },
    {
      id: "service-feedback-link",
      title: "제공기록지 링크 자동 발송",
      description: "서비스 종료 후 제공기록지 링크를 보냅니다.",
      active: true,
      requiresApproval: true,
      rows: [
        { id: "timing", label: "시점", value: "서비스 종료 후" },
        { id: "channel", label: "채널", value: "SMS" },
        { id: "recipient", label: "수신자", value: "고객" },
        { id: "template", label: "템플릿", value: "제공기록지 링크" },
        { id: "retry", label: "재시도", value: "사용" },
        { id: "approval", label: "승인", value: "필요" },
        { id: "status", label: "상태", value: "활성" },
      ],
    },
  ],
  pastTriggerConfig: {
    sendIntervalMinutes: 5,
    ruleOrder: [],
  },
  policyActivations: {
    "trigger-dispatch": true,
    "trigger-job-retry": true,
    "sms-retry": false,
    "past-trigger": true,
    "service-feedback-link": true,
    "duplicate-send-confirmation": true,
  },
};
const MESSAGE_SENDER_APPROVAL_QUERY_KEY = [
  "settings",
  "message-sender-approval",
] as const;

beforeAll(() => {
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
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
});

jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
  }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({ data: { branchId: "branch-1", branchName: "인천점", role: "owner" } }),
}));

jest.mock("@/providers/UserProvider", () => ({
  useInitialUser: () => ({ branchName: "인천점", role: "owner" }),
}));

jest.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));

jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
  useMessageTriggerRules: () => ({
    data: mockTriggerRules,
  }),
  useUpdateMessageTriggerRuleBranchActivation: () => ({
    mutate: mockUpdateBranchActivation,
    isPending: false,
  }),
}));

jest.mock("@/services/api", () => ({
  settingsApi: {
    getMessageAutomationConfig: jest.fn(),
    updateMessageAutomationConfig: jest.fn(),
    previewMessageAutomationConfig: jest.fn(),
    getMessageSenderApproval: jest.fn(),
    getMessageAutomationPolicies: jest.fn(),
    getClientRegistrationPolicy: jest.fn(),
    updateClientRegistrationPolicy: jest.fn(),
    updateMessageSettingsPolicyActivation: jest.fn(),
    requestMessageSenderApproval: jest.fn(),
  },
}));

const mockedSettingsApi = jest.mocked(settingsApi);

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });

  const view = render(
    <QueryClientProvider client={queryClient}>
      <MessagesSettingsPage />
    </QueryClientProvider>,
  );

  return {
    ...view,
    queryClient,
    rerenderPage: () =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <MessagesSettingsPage />
        </QueryClientProvider>,
      ),
  };
}

describe("MessagesSettingsPage", () => {
  beforeEach(() => {
    mockedSettingsApi.getMessageAutomationConfig.mockReset();
    mockedSettingsApi.getMessageAutomationConfig.mockResolvedValue(CONFIG);
    mockedSettingsApi.updateMessageAutomationConfig.mockReset();
    mockedSettingsApi.updateMessageAutomationConfig.mockImplementation(
      async ({ configuration }) => ({
        ...CONFIG,
        version: "v2",
        configuration,
      }),
    );
    mockSearchParams = new URLSearchParams();
    mockTriggerRules = DEFAULT_TRIGGER_RULES;
    mockPush.mockReset();
    mockReplace.mockReset();
    mockBack.mockReset();
    mockToast.mockReset();
    mockUpdateBranchActivation.mockReset();
    mockedSettingsApi.getMessageSenderApproval.mockReset();
    mockedSettingsApi.getMessageAutomationPolicies.mockReset();
    mockedSettingsApi.getClientRegistrationPolicy.mockReset();
    mockedSettingsApi.updateClientRegistrationPolicy.mockReset();
    mockedSettingsApi.updateMessageSettingsPolicyActivation.mockReset();
    mockedSettingsApi.requestMessageSenderApproval.mockReset();
    mockedSettingsApi.getMessageSenderApproval.mockResolvedValue(APPROVED);
    mockedSettingsApi.getMessageAutomationPolicies.mockResolvedValue(POLICIES);
    mockedSettingsApi.getClientRegistrationPolicy.mockResolvedValue({
      clientAutoRegistration: true,
      greetingOnAutoRegistration: false,
    });
    mockedSettingsApi.updateClientRegistrationPolicy.mockImplementation(async (patch) => ({
      clientAutoRegistration: patch.clientAutoRegistration ?? true,
      greetingOnAutoRegistration: patch.greetingOnAutoRegistration ?? false,
    }));
    mockedSettingsApi.updateMessageSettingsPolicyActivation.mockImplementation(
      async (policyId, enabled) => ({ policyId, enabled }),
    );
    mockedSettingsApi.requestMessageSenderApproval.mockResolvedValue(UNAPPROVED);
  });

  it("opts out of list bottom padding on the message settings screen", async () => {
    const { container } = renderPage();
    expect(await screen.findByText("8개")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="list-pane"]')).toHaveClass("listPaneNoBottomPadding");
  });

  it("shows a skeleton without a visible spinner while the selected policy configuration loads", async () => {
    mockedSettingsApi.getMessageAutomationConfig.mockImplementationOnce(() => new Promise(() => undefined));
    mockSearchParams = new URLSearchParams({ item: "trigger-dispatch" });
    renderPage();
    const status = await screen.findByRole("status", { name: "메시지 설정을 불러오는 중" });
    expect(status).toHaveClass("sr-only");
    expect(status.parentElement?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
  });

  it("shows eight settings without an application item for an approved user", async () => {
    renderPage();

    expect(await screen.findByText("8개")).toBeInTheDocument();
    expect(screen.queryByText("메시지 발송 기능 신청")).not.toBeInTheDocument();
    expect(screen.getByText("자동 전송 실행")).toBeInTheDocument();
    expect(screen.getByText("고객 자동 등록")).toBeInTheDocument();
    expect(screen.getByText("중복 전송 확인")).toBeInTheDocument();
  });

  it("updates the real policy when a list switch is toggled", async () => {
    renderPage();

    const triggerDispatchSwitch = await screen.findByRole("switch", {
      name: "자동 전송 실행 활성화",
    });
    fireEvent.click(triggerDispatchSwitch);

    await waitFor(() => {
      expect(mockedSettingsApi.updateMessageSettingsPolicyActivation)
        .toHaveBeenCalledWith("trigger-dispatch", false);
    });
    await waitFor(() => expect(triggerDispatchSwitch).toBeEnabled());
  });

  it.each([false, true])("opens quiet-hours detail with the list toggle draft (initially enabled: %s)", async (enabled) => {
    mockedSettingsApi.getMessageAutomationConfig.mockResolvedValue({
      ...CONFIG,
      configuration: {
        ...CONFIG.configuration,
        quietHours: { ...CONFIG.configuration.quietHours, enabled },
      },
    });
    const { container, rerenderPage } = renderPage();

    fireEvent.click(
      await screen.findByRole("switch", { name: "심야 시간 메시지 전송 금지 활성화" }),
    );

    expect(mockPush).toHaveBeenCalledWith("?item=quiet-hours", { scroll: false });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockedSettingsApi.updateMessageAutomationConfig).not.toHaveBeenCalled();

    mockSearchParams = new URLSearchParams({ item: "quiet-hours" });
    rerenderPage();

    expect(container.querySelector('[data-slot="detail-pane"]'))
      .toHaveAttribute("aria-hidden", "false");
    const saveButton = screen.getByRole("button", { name: "저장" });
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mockedSettingsApi.updateMessageAutomationConfig).toHaveBeenCalledWith({
        expectedVersion: CONFIG.version,
        configuration: {
          ...CONFIG.configuration,
          quietHours: { ...CONFIG.configuration.quietHours, enabled: !enabled },
        },
      }, "branch-1");
    });
    await waitFor(() => expect(saveButton).toBeDisabled());
  });

  it("cancels the quiet-hours list toggle draft without saving", async () => {
    const { rerenderPage } = renderPage();

    fireEvent.click(
      await screen.findByRole("switch", { name: "심야 시간 메시지 전송 금지 활성화" }),
    );
    mockSearchParams = new URLSearchParams({ item: "quiet-hours" });
    rerenderPage();

    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));

    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
    expect(mockedSettingsApi.updateMessageAutomationConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "설정 목록으로 돌아가기" }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    mockSearchParams = new URLSearchParams();
    rerenderPage();
    expect(screen.getByRole("switch", { name: "심야 시간 메시지 전송 금지 활성화" }))
      .not.toBeChecked();
  });

  it("guards leaving the quiet-hours list toggle draft until discard is confirmed", async () => {
    const { rerenderPage } = renderPage();

    fireEvent.click(
      await screen.findByRole("switch", { name: "심야 시간 메시지 전송 금지 활성화" }),
    );
    mockSearchParams = new URLSearchParams({ item: "quiet-hours" });
    rerenderPage();

    fireEvent.click(screen.getByRole("button", { name: "설정 목록으로 돌아가기" }));
    const dialog = await screen.findByRole("dialog", { name: "변경 내용을 취소할까요?" });
    expect(dialog).toHaveAccessibleDescription("저장하지 않은 변경 내용은 취소됩니다. 변경 내용을 취소할까요?");
    expect(screen.getByText("저장하지 않은 변경 내용은 취소됩니다. 변경 내용을 취소할까요?")).toHaveClass("text-balance");
    expect(mockBack).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    expect(mockBack).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "설정 목록으로 돌아가기" }));
    fireEvent.click(await screen.findByRole("button", { name: "변경 취소" }));

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockedSettingsApi.updateMessageAutomationConfig).not.toHaveBeenCalled();
    mockSearchParams = new URLSearchParams();
    rerenderPage();
    expect(screen.getByRole("switch", { name: "심야 시간 메시지 전송 금지 활성화" }))
      .not.toBeChecked();
  });

  it("reuses the client registration setting when its list switch is toggled", async () => {
    renderPage();

    fireEvent.click(
      await screen.findByRole("switch", { name: "고객 자동 등록 활성화" }),
    );

    await waitFor(() => {
      expect(mockedSettingsApi.updateClientRegistrationPolicy.mock.calls[0]?.[0])
        .toEqual({ clientAutoRegistration: false });
    });
  });

  it("persists the duplicate-send confirmation switch", async () => {
    renderPage();

    fireEvent.click(
      await screen.findByRole("switch", { name: "중복 전송 확인 활성화" }),
    );

    await waitFor(() => {
      expect(mockedSettingsApi.updateMessageSettingsPolicyActivation)
        .toHaveBeenCalledWith("duplicate-send-confirmation", false);
    });
  });

  it("reuses the service-record rule activation endpoint for its switch", async () => {
    renderPage();

    fireEvent.click(
      await screen.findByRole("switch", { name: "제공기록지 링크 자동 발송 활성화" }),
    );

    expect(mockUpdateBranchActivation).toHaveBeenCalledWith(
      {
        id: "system:service_record_link",
        dto: { isActive: false },
      },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    expect(mockedSettingsApi.updateMessageSettingsPolicyActivation)
      .not.toHaveBeenCalledWith("service-feedback-link", expect.anything());
  });

  describe("caregiver missed-record reminder switches", () => {
    const REMINDER_RULES = [
      { id: "system:service_record_link", isActive: true, templateKey: "SERVICE_RECORD_LINK" },
      { id: "rule-uuid-reminder", isActive: true, templateKey: "SERVICE_RECORD_REMINDER" },
      { id: "rule-uuid-missed", isActive: false, templateKey: "SERVICE_RECORD_MISSED_DATES" },
    ];

    it("lists both next to the caregiver-link switch, found by template key", async () => {
      mockTriggerRules = REMINDER_RULES;
      renderPage();

      const link = await screen.findByRole("switch", { name: "제공기록지 링크 자동 발송 활성화" });
      const reminder = screen.getByRole("switch", { name: "제공기록지 미작성 알림 활성화" });
      const missed = screen.getByRole("switch", { name: "제공기록지 미제출 날짜 안내 활성화" });
      const switches = screen.getAllByRole("switch");
      expect(switches.indexOf(reminder)).toBe(switches.indexOf(link) + 1);
      expect(switches.indexOf(missed)).toBe(switches.indexOf(link) + 2);
      expect(reminder).toBeChecked();
      expect(missed).not.toBeChecked();
      expect(screen.getByText(/기록이 없는 날의 다음 날 오전 9시 · 담당 제공인력 · SMS/)).toBeInTheDocument();
      expect(screen.getByText(/서비스 종료일 오전 9시 · 담당 제공인력 · SMS/)).toBeInTheDocument();
    });

    it("toggles each with the branch-activation call for that rule id", async () => {
      mockTriggerRules = REMINDER_RULES;
      renderPage();

      fireEvent.click(await screen.findByRole("switch", { name: "제공기록지 미작성 알림 활성화" }));
      expect(mockUpdateBranchActivation).toHaveBeenLastCalledWith(
        { id: "rule-uuid-reminder", dto: { isActive: false } },
        expect.objectContaining({ onError: expect.any(Function) }),
      );
      fireEvent.click(screen.getByRole("switch", { name: "제공기록지 미제출 날짜 안내 활성화" }));
      expect(mockUpdateBranchActivation).toHaveBeenLastCalledWith(
        { id: "rule-uuid-missed", dto: { isActive: true } },
        expect.objectContaining({ onError: expect.any(Function) }),
      );
      expect(mockedSettingsApi.updateMessageSettingsPolicyActivation).not.toHaveBeenCalled();
    });

    it("adds nothing when the rules are not in the branch's list", async () => {
      renderPage();

      await screen.findByRole("switch", { name: "제공기록지 링크 자동 발송 활성화" });
      expect(screen.queryByRole("switch", { name: /제공기록지 미작성 알림/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("switch", { name: /제공기록지 미제출 날짜 안내/ })).not.toBeInTheDocument();
    });
  });

  it("shows the sender approval form for the unapproved-only deep link", async () => {
    mockedSettingsApi.getMessageSenderApproval.mockResolvedValue(UNAPPROVED);
    mockSearchParams = new URLSearchParams({ item: "current-tenant" });
    renderPage();

    expect(
      await screen.findByLabelText(/알리고 문자 서비스 이용약관/),
    ).toBeInTheDocument();
  });

  it("replaces a disappeared item URL and shows the list after navigation", async () => {
    mockedSettingsApi.getMessageSenderApproval.mockResolvedValue(UNAPPROVED);
    mockSearchParams = new URLSearchParams({ item: "current-tenant" });
    const { container, queryClient, rerenderPage } = renderPage();

    expect(
      await screen.findByLabelText(/알리고 문자 서비스 이용약관/),
    ).toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(MESSAGE_SENDER_APPROVAL_QUERY_KEY, APPROVED);
    });

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/messages/settings", {
        scroll: false,
      });
    });

    mockSearchParams = new URLSearchParams();
    rerenderPage();

    const listPane = container.querySelector('[data-slot="list-pane"]');
    const detailPane = container.querySelector('[data-slot="detail-pane"]');
    expect(listPane).toHaveAttribute("aria-hidden", "false");
    expect(detailPane).toHaveAttribute("aria-hidden", "true");
    expect(detailPane).toHaveAttribute("inert");
    expect(screen.queryByText("메시지 발송 기능 신청")).not.toBeInTheDocument();
  });

  it("pushes the selected item URL and opens detail after navigation", async () => {
    const { container, rerenderPage } = renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: /자동 전송 실행/ }),
    );

    expect(mockPush).toHaveBeenCalledWith("?item=trigger-dispatch", {
      scroll: false,
    });

    mockSearchParams = new URLSearchParams({ item: "trigger-dispatch" });
    rerenderPage();

    const listPane = container.querySelector('[data-slot="list-pane"]');
    expect(listPane).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("전송 대상")).toBeInTheDocument();
    expect(screen.getByText("승인된 자동 전송 규칙")).toBeInTheDocument();
  });

  it("does not push the already selected item again", async () => {
    const { rerenderPage } = renderPage();
    const itemButton = await screen.findByRole("button", {
      name: /자동 전송 실행/,
    });

    fireEvent.click(itemButton);
    mockSearchParams = new URLSearchParams({ item: "trigger-dispatch" });
    rerenderPage();
    fireEvent.click(itemButton);

    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it("reuses the reserved count badge content as settings queries settle", async () => {
    let resolveApproval: (value: MessageSenderApprovalResponse) => void = () => undefined;
    mockedSettingsApi.getMessageSenderApproval.mockImplementationOnce(
      () => new Promise((resolve) => { resolveApproval = resolve; }),
    );
    const { container } = renderPage();
    const count = container.querySelector<HTMLElement>('[data-slot="settings-list-count"]')!;
    const badge = count?.closest('[data-component$="_header_title-row_count"]');
    const placeholder = count?.querySelector('[data-source-component="ListCountSkeleton"]');
    expect(badge).toBeInTheDocument();
    expect(placeholder).toBeInTheDocument();

    await screen.findByRole("switch", { name: "중복 전송 확인 활성화" });
    expect(placeholder).toBeInTheDocument();

    await act(async () => { resolveApproval(APPROVED); });

    expect(await within(count).findByText(`${POLICIES.policies.length + 3}개`)).toBeVisible();
    expect(badge).toContainElement(count);
    expect(placeholder).not.toBeInTheDocument();
  });

  it("keeps a deep-linked detail closed while settings are loading", async () => {
    let resolveApproval: (value: MessageSenderApprovalResponse) => void =
      () => undefined;
    let resolvePolicies: (value: MessageAutomationPoliciesResponse) => void =
      () => undefined;
    mockedSettingsApi.getMessageSenderApproval.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveApproval = resolve;
        }),
    );
    mockedSettingsApi.getMessageAutomationPolicies.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePolicies = resolve;
        }),
    );
    mockSearchParams = new URLSearchParams({ item: "trigger-dispatch" });
    const { container } = renderPage();

    expect(
      container.querySelector('[data-source-component="SettingsRowsSkeleton"]'),
    ).toBeInTheDocument();
    const detailPane = container.querySelector('[data-slot="detail-pane"]');
    expect(detailPane).toHaveAttribute("aria-hidden", "true");
    expect(detailPane).toHaveAttribute("inert");

    await act(async () => {
      resolveApproval(APPROVED);
      resolvePolicies(POLICIES);
    });

    await waitFor(() => {
      expect(detailPane).toHaveAttribute("aria-hidden", "false");
    });
    expect(await screen.findByText("전송 대상")).toBeInTheDocument();
  });

  it("uses browser history back after pushing a detail URL", async () => {
    const { rerenderPage } = renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: /자동 전송 실행/ }),
    );
    mockSearchParams = new URLSearchParams({ item: "trigger-dispatch" });
    rerenderPage();

    fireEvent.click(
      screen.getByRole("button", { name: "설정 목록으로 돌아가기" }),
    );

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("replaces a deep-link detail URL when returning to the list", async () => {
    mockSearchParams = new URLSearchParams({ item: "trigger-dispatch" });
    renderPage();

    expect(await screen.findByText("전송 대상")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "설정 목록으로 돌아가기" }),
    );

    expect(mockReplace).toHaveBeenCalledWith("/messages/settings", {
      scroll: false,
    });
    expect(mockBack).not.toHaveBeenCalled();
  });

  it("replaces an unknown item URL", async () => {
    mockSearchParams = new URLSearchParams({ item: "nonexistent" });
    renderPage();

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/messages/settings", {
        scroll: false,
      });
    });
  });

  it("shows all three duplicate-send policy rows", async () => {
    mockSearchParams = new URLSearchParams({
      item: "duplicate-send-confirmation",
    });
    renderPage();

    expect(
      await screen.findByText("같은 번호 · 같은 메시지"),
    ).toBeInTheDocument();
    expect(screen.getByText("최근 72시간")).toBeInTheDocument();
    expect(screen.getByText("전송 전 확인 모달")).toBeInTheDocument();
  });

  it("keeps local settings visible and retries after a policies error", async () => {
    mockedSettingsApi.getMessageAutomationPolicies.mockRejectedValue(
      new Error("policies unavailable"),
    );
    renderPage();

    expect(
      await screen.findByText("자동 전송 정책을 불러오지 못했습니다"),
    ).toBeInTheDocument();
    expect(screen.getByText("고객 자동 등록")).toBeInTheDocument();
    expect(screen.getByText("중복 전송 확인")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "재시도" }));

    await waitFor(() => {
      expect(mockedSettingsApi.getMessageAutomationPolicies).toHaveBeenCalledTimes(2);
    });
  });

  it("keeps the sender-approval deep link on screen and retries after an approval error", async () => {
    mockedSettingsApi.getMessageSenderApproval.mockRejectedValue(
      new Error("approval unavailable"),
    );
    mockSearchParams = new URLSearchParams({ item: "current-tenant" });
    renderPage();

    expect(
      await screen.findByText("메시지 발송 신청 상태를 불러오지 못했습니다"),
    ).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "신청 상태 재시도" }));
    await waitFor(() => {
      expect(mockedSettingsApi.getMessageSenderApproval).toHaveBeenCalledTimes(2);
    });
  });
});
