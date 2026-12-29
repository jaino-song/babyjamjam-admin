import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";

import { MessageTriggerList } from "../MessageTriggerList";
import {
  useUpdateMessageTriggerRuleBranchActivation,
  useUpdateMessageTriggerRule,
} from "@/features/message-triggers/hooks/use-message-triggers";
import type { MessageTriggerRule } from "@/features/message-triggers/types";
import type { MessageTriggerRuleGroupList, MessageTriggerRuleGroupView } from "@babyjamjam/shared/types/message";
import { messageRuleGroupsApi } from "@/services/api";
import { fetchAllMessageLogs } from "@/lib/messages/logs";

let mockBranchId: string | null = "branch-1";
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({ data: { branchId: mockBranchId } }) }));
jest.mock("@/services/api", () => ({ messageRuleGroupsApi: { list: jest.fn(), update: jest.fn() } }));

jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
  useUpdateMessageTriggerRuleBranchActivation: jest.fn(),
  useUpdateMessageTriggerRule: jest.fn(),
}));

jest.mock("@/lib/messages/logs", () => ({
  fetchAllMessageLogs: jest.fn(),
}));

const mockGroupQuery = jest.fn();
const GROUPS_KEY = [...messageTriggerKeys.all, "rule-groups", "branch-1"] as const;
const mockUseUpdateMessageTriggerRule = useUpdateMessageTriggerRule as jest.Mock;
const mockUseUpdateMessageTriggerRuleBranchActivation = useUpdateMessageTriggerRuleBranchActivation as jest.Mock;
const mockFetchAllMessageLogs = fetchAllMessageLogs as jest.Mock;

function createRule(overrides: Partial<MessageTriggerRule> = {}): MessageTriggerRule {
  return {
    id: "rule-start",
    branchId: "branch-1",
    name: "실제 서비스 시작 규칙",
    isActive: true,
    eventType: "SERVICE_START",
    offsetType: "BEFORE_DAYS",
    offsetDays: 1,
    recipientType: "CLIENT",
    templateKey: "SERVICE_START_REMINDER",
    targetClientStatus: "all",
    retryOnFailure: true,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function currentMonthIso(day = 5) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), day, 9, 0, 0).toISOString();
}

function previousMonthIso() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() - 1, 5, 9, 0, 0).toISOString();
}

function monthLabel() {
  return new Intl.DateTimeFormat("ko-KR", { month: "numeric" }).format(new Date());
}

function renderPage(onEdit?: (rule: MessageTriggerRule) => void, { groups = [], selectedId, onEditGroup, seedGroups = true }: { groups?: MessageTriggerRuleGroupView[]; selectedId?: string; onEditGroup?: (group: MessageTriggerRuleGroupView) => void; seedGroups?: boolean } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, retryOnMount: false, refetchOnMount: false },
      mutations: { retry: false },
    },
  });
  if (seedGroups) {
    const fixture = mockGroupQuery();
    const query = queryClient.getQueryCache().build<MessageTriggerRuleGroupList, Error>(queryClient, { queryKey: GROUPS_KEY });
    if (fixture.isPaused && fixture.data === undefined) onlineManager.setOnline(false);
    const data = fixture.data === undefined ? undefined : { groups, standaloneRules: fixture.data };
    // Seed the actual QueryClient state formerly controlled through the removed
    // rules hook. Error/paused/loading cases still exercise useQuery itself.
    query.setState({ data, dataUpdatedAt: data ? Date.now() : 0, status: fixture.isError ? "error" : data ? "success" : "pending", error: fixture.isError ? new Error("group read unavailable") : null, fetchStatus: fixture.isPaused ? "paused" : fixture.isFetching || fixture.isLoading ? "fetching" : "idle" });
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <MessageTriggerList data-component="mobile_messages_triggers_test_list" canManage onEdit={onEdit} onEditGroup={onEditGroup} selectedId={selectedId} />
    </QueryClientProvider>,
  );
}

describe("MessageTriggerList", () => {
  const updateMutate = jest.fn();
  const branchActivationMutate = jest.fn();

  beforeEach(() => {
    onlineManager.setOnline(true);
    mockBranchId = "branch-1";
    jest.mocked(messageRuleGroupsApi.list).mockReset();
    jest.mocked(messageRuleGroupsApi.update).mockReset();
    jest.mocked(messageRuleGroupsApi.list).mockImplementation(() => new Promise<MessageTriggerRuleGroupList>(() => undefined));
    updateMutate.mockClear();
    mockFetchAllMessageLogs.mockResolvedValue([]);
    mockUseUpdateMessageTriggerRule.mockReturnValue({
      isPending: false,
      mutate: updateMutate,
    });
    mockUseUpdateMessageTriggerRuleBranchActivation.mockReturnValue({
      isPending: false,
      mutate: branchActivationMutate,
    });
    mockGroupQuery.mockReturnValue({
      data: [],
      isError: false,
      isLoading: false,
    });
  });

  afterEach(() => {
    onlineManager.setOnline(true);
    jest.clearAllMocks();
  });

  it("renders only actual trigger rules instead of fallback rows", async () => {
    mockGroupQuery.mockReturnValue({
      data: [createRule({ sendTime: "14:37" })],
      isError: false,
      isLoading: false,
    });
    mockFetchAllMessageLogs.mockResolvedValue([
      {
        id: 1,
        templateKey: "SERVICE_START_REMINDER",
        status: "sent",
        createdAt: currentMonthIso(5),
        ruleId: "rule-start",
        ruleName: "실제 서비스 시작 규칙",
        eventType: "SERVICE_START",
      },
      {
        id: 2,
        templateKey: "SERVICE_START_REMINDER",
        status: "failed",
        createdAt: currentMonthIso(6),
        ruleId: "rule-start",
        ruleName: "실제 서비스 시작 규칙",
        eventType: "SERVICE_START",
      },
      {
        id: 3,
        templateKey: "CLIENT_WELCOME",
        status: "sent",
        createdAt: currentMonthIso(6),
        ruleId: "rule-client",
        ruleName: "다른 규칙",
        eventType: "CLIENT_CREATED",
      },
      {
        id: 4,
        templateKey: "SERVICE_START_REMINDER",
        status: "sent",
        createdAt: previousMonthIso(),
        ruleId: "rule-start",
        ruleName: "실제 서비스 시작 규칙",
        eventType: "SERVICE_START",
      },
    ]);

    renderPage();

    expect(screen.queryByText("신규 고객 인사 SMS")).not.toBeInTheDocument();
    expect(screen.getByText("실제 서비스 시작 규칙")).toBeInTheDocument();
    expect(screen.queryByText("고객 등록 환영")).not.toBeInTheDocument();

    const count = await screen.findByText(`${monthLabel()} 2건`);
    const subtitle = count.closest('[data-component$="_copy_subtitle"]');
    expect(subtitle).toHaveTextContent("서비스 시작 1일 전 14:37 (한국 시간) · 고객 · SMS");
  });

  it("keeps the long rule row, edit arrow and switch mounted while the log count loads", async () => {
    let resolveLogs!: (logs: []) => void;
    mockFetchAllMessageLogs.mockReturnValueOnce(new Promise(resolve => {
      resolveLogs = resolve;
    }));
    const name = "서비스 시작 하루 전 고객과 제공인력에게 서비스 기록 링크 보내기";
    mockGroupQuery.mockReturnValue({ data: [createRule({ name })], isLoading: false, isError: false });
    const { container } = renderPage(jest.fn());
    const card = container.querySelector('[data-source-component="SettingsListCard"]');
    const row = container.querySelector('[data-trigger-id="rule-start"]');
    const layout = row?.querySelector('[data-slot="settings-row-layout"]');
    const switchSlot = row?.querySelector('[data-slot="settings-row-control"]');
    const chevron = layout?.querySelector('[data-slot="settings-row-chevron"]');
    const toggle = screen.getByRole("switch", { name: `${name} 비활성화` });
    const title = screen.getByText(name);
    expect(title).not.toHaveClass("truncate");
    expect(layout).toHaveClass("automationRule");
    expect(layout).toContainElement(title);
    expect(switchSlot).toContainElement(toggle);
    expect(layout).not.toContainElement(toggle);
    expect(chevron).toBeVisible();
    expect(screen.getByRole("status", { name: "발송 건수 집계 중" })).toBeInTheDocument();
    expect(screen.queryByText(`${monthLabel()} 0건`)).not.toBeInTheDocument();

    resolveLogs([]);
    await screen.findByText(`${monthLabel()} 0건`);
    expect(container.querySelector('[data-source-component="SettingsListCard"]')).toBe(card);
    expect(container.querySelector('[data-trigger-id="rule-start"]')).toBe(row);
    expect(row?.querySelector('[data-slot="settings-row-layout"]')).toBe(layout);
    expect(row?.querySelector('[data-slot="settings-row-control"]')).toBe(switchSlot);
    expect(row?.querySelector('[data-slot="settings-row-chevron"]')).toBe(chevron);
    expect(screen.getByRole("switch", { name: `${name} 비활성화` })).toBe(toggle);
  });

  it("displays the computed service-record timing instead of its carrier rule timing", () => {
    mockGroupQuery.mockReturnValue({
      data: [createRule({
        id: "system:service_record_link", branchId: null,
        name: "제공기록지 작성 링크", offsetType: "SAME_DAY", offsetDays: 0,
        sendTime: "15:00", recipientType: "PRIMARY_EMPLOYEE", templateKey: "SERVICE_RECORD_LINK",
      }), createRule({ id: "other-start", offsetType: "SAME_DAY", offsetDays: 0, sendTime: "15:00" })],
      isError: false, isLoading: false,
    });
    renderPage();
    expect(screen.getByText(/서비스 시작 1일 전 12:00 \(한국 시간\) · 늦게 등록되면 즉시 발송 · 주 담당 제공인력 · SMS/)).toBeInTheDocument();
    expect(screen.getByText(/서비스 시작 당일 15:00 \(한국 시간\) · 고객 · SMS/)).toBeInTheDocument();
  });

  describe("caregiver missed-record reminder rules", () => {
    const reminderRule = () => createRule({
      id: "rule-uuid-reminder", branchId: null, name: "제공기록지 미작성 알림",
      eventType: "SERVICE_START", offsetType: "SAME_DAY", offsetDays: 0, sendTime: "09:00",
      recipientType: "PRIMARY_EMPLOYEE", templateKey: "SERVICE_RECORD_REMINDER", isActive: true,
    });
    const missedDatesRule = () => createRule({
      id: "rule-uuid-missed", branchId: null, name: "제공기록지 미제출 날짜 안내",
      eventType: "SERVICE_END", offsetType: "SAME_DAY", offsetDays: 0, sendTime: "09:00",
      recipientType: "PRIMARY_EMPLOYEE", templateKey: "SERVICE_RECORD_MISSED_DATES", isActive: false,
    });

    it("shows both rules with their own timing, never the nominal event and offset", async () => {
      mockGroupQuery.mockReturnValue({ data: [reminderRule(), missedDatesRule()], isError: false, isLoading: false });
      renderPage(jest.fn());

      const reminder = await screen.findByText("제공기록지 미작성 알림");
      expect(reminder.closest("[data-trigger-key]")).toHaveTextContent("기록이 없는 날의 다음 날 오전 9시 · 담당 제공인력 · SMS");
      const missed = screen.getByText("제공기록지 미제출 날짜 안내");
      expect(missed.closest("[data-trigger-key]")).toHaveTextContent("서비스 종료일 오전 9시 · 담당 제공인력 · SMS");
      expect(document.body).not.toHaveTextContent("서비스 시작 당일");
      expect(document.body).not.toHaveTextContent("서비스 종료 당일");
    });

    it("toggles with the branch-activation call for that rule id and nothing else", async () => {
      mockGroupQuery.mockReturnValue({ data: [reminderRule(), missedDatesRule()], isError: false, isLoading: false });
      renderPage(jest.fn());

      fireEvent.click(await screen.findByRole("switch", { name: "제공기록지 미작성 알림 비활성화" }));
      expect(branchActivationMutate).toHaveBeenLastCalledWith({ id: "rule-uuid-reminder", dto: { isActive: false } });

      fireEvent.click(screen.getByRole("switch", { name: "제공기록지 미제출 날짜 안내 활성화" }));
      expect(branchActivationMutate).toHaveBeenLastCalledWith({ id: "rule-uuid-missed", dto: { isActive: true } });
      expect(branchActivationMutate).toHaveBeenCalledTimes(2);
      expect(updateMutate).not.toHaveBeenCalled();
    });

    it("has no edit or delete: the row does not open the editor and shows no chevron", async () => {
      const onEdit = jest.fn();
      mockGroupQuery.mockReturnValue({ data: [reminderRule(), missedDatesRule()], isError: false, isLoading: false });
      renderPage(onEdit);

      fireEvent.click(await screen.findByText("제공기록지 미작성 알림"));
      fireEvent.click(screen.getByText("제공기록지 미제출 날짜 안내"));
      expect(onEdit).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: /제공기록지 미작성 알림 설정/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /삭제/ })).not.toBeInTheDocument();
    });

    it("stays on branch activation even if a row ever carried a branch id", async () => {
      mockGroupQuery.mockReturnValue({ data: [{ ...reminderRule(), branchId: "branch-1" }], isError: false, isLoading: false });
      renderPage(jest.fn());

      fireEvent.click(await screen.findByRole("switch", { name: "제공기록지 미작성 알림 비활성화" }));
      expect(branchActivationMutate).toHaveBeenCalledWith({ id: "rule-uuid-reminder", dto: { isActive: false } });
      expect(updateMutate).not.toHaveBeenCalled();
    });
  });

  it("updates the selected real rule when the toggle row is pressed", async () => {
    mockGroupQuery.mockReturnValue({
      data: [createRule({ isActive: true })],
      isError: false,
      isLoading: false,
    });

    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /실제 서비스 시작 규칙/ }));

    expect(updateMutate).toHaveBeenCalledWith({
      id: "rule-start",
      dto: { isActive: false },
    });
  });

  it("uses branch activation for global rules without sending the content DTO", async () => {
    mockGroupQuery.mockReturnValue({
      data: [createRule({ id: "global-rule", branchId: null, isActive: true })],
      isError: false,
      isLoading: false,
    });

    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /실제 서비스 시작 규칙/ }));

    expect(branchActivationMutate).toHaveBeenCalledWith({
      id: "global-rule",
      dto: { isActive: false },
    });
    expect(updateMutate).not.toHaveBeenCalled();
  });

  it("disables a global-locked rule toggle", async () => {
    mockGroupQuery.mockReturnValue({
      data: [createRule({ branchId: null, isLockedByGlobal: true })],
      isError: false,
      isLoading: false,
    });

    renderPage();

    expect(await screen.findByRole("button", { name: /실제 서비스 시작 규칙/ })).toBeDisabled();
  });

  it("separates rule editing from the active toggle in management mode", async () => {
    const onEdit = jest.fn();
    const rule = createRule({ isActive: true });
    mockGroupQuery.mockReturnValue({ data: [rule], isError: false, isLoading: false });

    renderPage(onEdit);

    fireEvent.click(await screen.findByRole("button", { name: "실제 서비스 시작 규칙 설정" }));
    expect(onEdit).toHaveBeenCalledWith(rule);
    expect(updateMutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("switch", { name: "실제 서비스 시작 규칙 비활성화" }));
    expect(updateMutate).toHaveBeenCalledWith({ id: "rule-start", dto: { isActive: false } });
  });

  it("renders the service information trigger seven days before service start", async () => {
    mockGroupQuery.mockReturnValue({
      data: [
        createRule({
          id: "rule-service-info",
          name: "서비스 시작 7일 전 서비스 안내",
          offsetDays: 7,
          templateKey: "SERVICE_INFO",
        }),
      ],
      isError: false,
      isLoading: false,
    });

    renderPage();

    expect(screen.getByText("서비스 시작 7일 전 서비스 안내")).toBeInTheDocument();
    expect(screen.getByText(/서비스 시작 7일 전 09:00 \(한국 시간\) · 고객 · SMS/)).toBeInTheDocument();
    const serviceInfoRow = screen.getByRole("button", { name: /서비스 시작 7일 전 서비스 안내/ });
    const serviceInfoItem = serviceInfoRow.closest('[data-trigger-channel="SMS"]');
    expect(serviceInfoItem).toHaveAttribute("data-trigger-channel", "SMS");
    expect(serviceInfoItem?.querySelector("svg")).toHaveClass("lucide-message-square-text");
  });

  it("shows an empty state when no real trigger rule exists", () => {
    renderPage();

    expect(screen.getByText("등록된 자동 전송 트리거가 없습니다.")).toBeInTheDocument();
    expect(screen.getByText("0개")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([false, true])("shows an unknown count and skeleton for a cold rules load (paused=%s)", (isPaused) => {
    mockGroupQuery.mockReturnValue({ data: undefined, isPending: true, isLoading: !isPaused, isError: false, isFetching: !isPaused, isPaused, status: "pending", fetchStatus: isPaused ? "paused" : "fetching" });
    const { container } = renderPage();
    expect(screen.getByText("—개")).toBeInTheDocument();
    expect(screen.queryByText("0개")).not.toBeInTheDocument();
    expect(screen.queryByText("등록된 자동 전송 트리거가 없습니다.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const rows = container.querySelectorAll('[data-component$="_items_loading_row"]');
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row).toHaveClass("automationRule");
  });

  it("preserves the empty state for disabled pending rules that are not paused", () => {
    mockBranchId = null;
    mockGroupQuery.mockReturnValue({ data: undefined, isPending: true, isLoading: false, isError: false, isFetching: false, isPaused: false, status: "pending", fetchStatus: "idle" });
    renderPage();
    expect(screen.getByText("0개")).toBeInTheDocument();
    expect(screen.getByText("등록된 자동 전송 트리거가 없습니다.")).toBeInTheDocument();
  });

  it("keeps cached rules and count during a paused refetch", () => {
    mockGroupQuery.mockReturnValue({ data: [createRule()], isLoading: false, isError: false, isPaused: true });
    const { container } = renderPage();
    expect(screen.getByText("실제 서비스 시작 규칙")).toBeInTheDocument();
    expect(screen.getByText("1개")).toBeInTheDocument();
    expect(container.querySelector('[data-component$="_items_loading_row"]')).not.toBeInTheDocument();
  });

  it("shows an unavailable count and retries a failed first rules load", () => {
    mockGroupQuery.mockReturnValue({ data: undefined, isLoading: false, isError: true, isFetching: false });
    renderPage();
    expect(screen.getByText("—개")).toBeInTheDocument();
    expect(screen.queryByText("0개")).not.toBeInTheDocument();
    expect(screen.queryByText("등록된 자동 전송 트리거가 없습니다.")).not.toBeInTheDocument();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("data-size", "panel");
    expect(alert).toHaveTextContent("자동 전송 트리거를 불러오지 못했습니다.");
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(messageRuleGroupsApi.list).toHaveBeenCalledTimes(1);
    expect(messageRuleGroupsApi.list).toHaveBeenCalledWith("branch-1");
  });

  it("retains a cached successful zero count after a failed refetch", () => {
    mockGroupQuery.mockReturnValue({ data: [], isLoading: false, isError: true, isFetching: false });
    renderPage();
    expect(screen.getByText("0개")).toBeInTheDocument();
    expect(screen.queryByText("—개")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("등록된 자동 전송 트리거가 없습니다.")).not.toBeInTheDocument();
  });

  it.each([false, true])("keeps cached rules and count above a retryable inline notice (fetching=%s)", (isFetching) => {
    mockGroupQuery.mockReturnValue({ data: [createRule()], isLoading: false, isError: true, isFetching });
    renderPage();
    const alert = screen.getByRole("alert");
    const row = screen.getByText("실제 서비스 시작 규칙");
    expect(alert).toHaveAttribute("data-size", "inline");
    expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(alert.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("1개")).toBeInTheDocument();
    const retry = within(alert).getByRole("button", { name: isFetching ? "다시 시도 중" : "다시 시도" });
    if (isFetching) {
      expect(retry).toBeDisabled();
      expect(messageRuleGroupsApi.list).not.toHaveBeenCalled();
    } else {
      fireEvent.click(retry);
      expect(messageRuleGroupsApi.list).toHaveBeenCalledTimes(1);
      expect(messageRuleGroupsApi.list).toHaveBeenCalledWith("branch-1");
    }
  });

  // M5: a branchless (system) rule is never editable (content is fixed), but this branch may
  // still opt out of it — the toggle stays live and routes through branch activation, never the
  // content DTO. Only isLockedByGlobal disables it (covered above).
  it("hides the edit affordance but keeps the toggle live for a branchless system rule (M5)", async () => {
    const onEdit = jest.fn();
    const rule = createRule({ id: "rule-system", branchId: null, name: "수동 발송 규칙" });
    mockGroupQuery.mockReturnValue({ data: [rule], isError: false, isLoading: false });

    renderPage(onEdit);

    await screen.findByText("수동 발송 규칙");
    expect(screen.queryByRole("button", { name: "수동 발송 규칙 설정" })).not.toBeInTheDocument();
    expect(onEdit).not.toHaveBeenCalled();

    const toggle = screen.getByRole("switch", { name: "수동 발송 규칙 비활성화" });
    expect(toggle).toBeEnabled();
    fireEvent.click(toggle);
    expect(branchActivationMutate).toHaveBeenCalledWith({ id: "rule-system", dto: { isActive: false } });
    expect(updateMutate).not.toHaveBeenCalled();
  });

  it("keeps the row toggle live for a branchless system rule when no onEdit is provided (M5)", async () => {
    const rule = createRule({ id: "rule-system", branchId: null, name: "수동 발송 규칙" });
    mockGroupQuery.mockReturnValue({ data: [rule], isError: false, isLoading: false });

    renderPage();

    const row = await screen.findByRole("button", { name: /수동 발송 규칙/ });
    expect(row).toBeEnabled();
    fireEvent.click(row);
    expect(branchActivationMutate).toHaveBeenCalledWith({ id: "rule-system", dto: { isActive: false } });
    expect(updateMutate).not.toHaveBeenCalled();
  });
  it("fetches a BOTH parent plus standalone rules through the branch-scoped group endpoint without child duplicates", async () => {
    const primary = createRule({ id: "child-primary", groupId: "group-both", name: "주 규칙", recipientType: "PRIMARY_EMPLOYEE", templateKey: "CAREGIVER_SERVICE_START_NOTICE" });
    const secondary = createRule({ ...primary, id: "child-secondary", name: "보조 규칙", recipientType: "SECONDARY_EMPLOYEE" });
    const group: MessageTriggerRuleGroupView = { id: "group-both", branchId: "branch-1", name: "주보조 배정 안내", recipientMode: "BOTH_EMPLOYEES", version: 3, createdAt: "2026-11-01", updatedAt: "2026-11-01", deletedAt: null, rules: [primary, secondary], eventType: "SERVICE_START", offsetType: "BEFORE_DAYS", offsetDays: 1, sendTime: "09:00", targetClientStatus: "all", retryOnFailure: true, isActive: true, recipientTemplates: { PRIMARY_EMPLOYEE: "CAREGIVER_SERVICE_START_NOTICE", SECONDARY_EMPLOYEE: "CAREGIVER_SERVICE_START_NOTICE" } };
    jest.mocked(messageRuleGroupsApi.list).mockResolvedValue({ groups: [group], standaloneRules: [createRule({ id: "system-rule", branchId: null, name: "기존 시스템 안내" })] });
    const onEditGroup = jest.fn();
    renderPage(jest.fn(), { seedGroups: false, selectedId: "group-both", onEditGroup });
    const parent = await screen.findByRole("button", { name: "주보조 배정 안내 설정" });
    expect(parent).toHaveAttribute("aria-current", "true");
    expect(screen.getAllByText("주보조 배정 안내")).toHaveLength(1);
    expect(screen.getByText("기존 시스템 안내")).toBeInTheDocument();
    expect(screen.getByText("2개")).toBeInTheDocument();
    expect(screen.queryByText("주 규칙")).not.toBeInTheDocument();
    expect(screen.queryByText("보조 규칙")).not.toBeInTheDocument();
    expect(screen.getByText(/주보조모두 · 배정 일정 기준/)).toBeInTheDocument();
    fireEvent.click(parent);
    expect(onEditGroup).toHaveBeenCalledWith(group);
    expect(messageRuleGroupsApi.list).toHaveBeenCalledWith("branch-1");
    expect(updateMutate).not.toHaveBeenCalled();
    expect(branchActivationMutate).not.toHaveBeenCalled();
  });

});
