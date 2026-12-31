import { act, fireEvent, render as renderBase, screen, waitFor } from "@testing-library/react";

import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import type { MessageTriggerRule, MessageTriggerRuleGroupList, MessageTriggerRuleGroupView } from "@babyjamjam/shared/types/message";
import { messageRuleGroupsApi } from "@/services/api";
import { MessagesTriggersPage } from "../MessagesTriggersPage";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
let mockSearchParams = new URLSearchParams();
type MockRule = MessageTriggerRule;
let mockGroups: MessageTriggerRuleGroupView[] = [];

let mockRules: MockRule[] = [];
let mockRulesQuery: {
  data?: MockRule[];
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
};

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: jest.fn(),
}));

const mockUseGetAuthUser = useGetAuthUser as jest.Mock;

jest.mock("@/services/api", () => ({ messageRuleGroupsApi: { list: jest.fn() } }));

function render(ui: ReactElement, { seedGroups = true } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, retryOnMount: false, refetchOnMount: false }, mutations: { retry: false } } });
  const syncFixture = () => {
    if (!seedGroups) return;
    const query = queryClient.getQueryCache().build<MessageTriggerRuleGroupList, Error>(queryClient, { queryKey: [...messageTriggerKeys.all, "rule-groups", "branch-1"] });
    query.setState({ data: { groups: mockGroups, standaloneRules: mockRulesQuery.data ?? mockRules }, dataUpdatedAt: Date.now(), status: mockRulesQuery.isError ? "error" : "success", error: mockRulesQuery.isError ? new Error("group fetch failed") : null, fetchStatus: mockRulesQuery.isFetching ? "fetching" : "idle" });
  };
  syncFixture();
  const tree = (element: ReactElement) => <QueryClientProvider client={queryClient}>{element}</QueryClientProvider>;
  const view = renderBase(tree(ui));
  return { ...view, queryClient, rerender: (element: ReactElement) => { act(() => { syncFixture(); view.rerender(tree(element)); }); } };
}

jest.mock("@/components/app/mobile-redesign/ClientRegistrationPolicySettings", () => ({
  ClientRegistrationPolicySettings: () => <div data-testid="client-registration-policy" />,
}));

jest.mock("@/components/app/mobile-redesign/MessageTriggerList", () => ({
  MessageTriggerList: ({
    canManage,
    automationSettings,
    onCreate,
    onEdit,
    onEditGroup,
  }: {
    canManage: boolean;
    automationSettings?: ReactElement | "loading";
    onCreate?: () => void;
    onEdit?: (rule: MockRule) => void;
    onEditGroup?: (group: MessageTriggerRuleGroupView) => void;
  }) => (
    <div data-testid="message-trigger-list">
      {automationSettings === "loading" ? <div data-testid="automation-settings-placeholder" /> : automationSettings}
      {canManage ? <button type="button" onClick={onCreate}>+ 규칙</button> : null}
      {canManage && mockGroups[0] ? <button type="button" onClick={() => onEditGroup?.(mockGroups[0])}>그룹 편집 열기</button> : null}
      {canManage && mockRules[0] ? (
        <button type="button" onClick={() => onEdit?.(mockRules[0])}>규칙 편집 열기</button>
      ) : null}
    </div>
  ),
}));

jest.mock("@/components/app/mobile-redesign/MessageTriggerEditor", () => ({
  MessageTriggerEditor: ({ "data-component": dataComponent, onDirtyChange }: {
    "data-component": string;
    onDirtyChange: (dirty: boolean) => void;
  }) => (
    <>
      <div data-component={dataComponent}>규칙 편집 화면</div>
      <button type="button" onClick={() => onDirtyChange(true)}>규칙 수정</button>
    </>
  ),
}));

beforeAll(() => {
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
});

describe("MessagesTriggersPage", () => {
  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    mockRules = [];
    mockGroups = [];
    jest.mocked(messageRuleGroupsApi.list).mockReset();
    jest.mocked(messageRuleGroupsApi.list).mockImplementation(() => new Promise<MessageTriggerRuleGroupList>(() => undefined));
    mockRulesQuery = {
      data: undefined,
      isError: false,
      isLoading: false,
      isFetching: false,
    };
    mockPush.mockReset();
    mockReplace.mockReset();
    mockBack.mockReset();
    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "manager" },
      isPending: false,
      isLoading: false,
      isFetching: false,
      isError: false,
    });
  });

  const createRule = (id = "rule-1"): MockRule => ({
    id,
    branchId: "branch-1",
    name: "서비스 시작 안내",
    isActive: true,
    eventType: "SERVICE_START",
    offsetType: "BEFORE_DAYS",
    offsetDays: 7,
    recipientType: "CLIENT",
    templateKey: "SERVICE_INFO",
    targetClientStatus: "all",
    retryOnFailure: true,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
  });

  const expectListVisible = (container: HTMLElement) => {
    const listPane = container.querySelector('[data-slot="list-pane"]');
    const detailPane = container.querySelector('[data-slot="detail-pane"]');

    expect(listPane).toHaveAttribute("aria-hidden", "false");
    expect(listPane).not.toHaveAttribute("inert");
    expect(detailPane).toHaveAttribute("aria-hidden", "true");
    expect(detailPane).toHaveAttribute("inert");
  };

  const expectDetailVisible = (container: HTMLElement) => {
    const listPane = container.querySelector('[data-slot="list-pane"]');
    const detailPane = container.querySelector('[data-slot="detail-pane"]');

    expect(listPane).toHaveAttribute("aria-hidden", "true");
    expect(listPane).toHaveAttribute("inert");
    expect(detailPane).toHaveAttribute("aria-hidden", "false");
    expect(detailPane).not.toHaveAttribute("inert");
  };

  it("closes a deleted rule detail when the shared trigger family is invalidated", async () => {
    mockSearchParams = new URLSearchParams({ item: "rule-1" });
    jest.mocked(messageRuleGroupsApi.list).mockResolvedValue({ groups: [], standaloneRules: [createRule()] });
    const view = render(<MessagesTriggersPage />, { seedGroups: false });
    await screen.findByText("규칙 편집 화면");
    expectDetailVisible(view.container);
    expect(mockReplace).not.toHaveBeenCalled();

    jest.mocked(messageRuleGroupsApi.list).mockResolvedValue({ groups: [], standaloneRules: [] });
    await act(async () => { await view.queryClient.invalidateQueries({ queryKey: messageTriggerKeys.all }); });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/messages/automation", { scroll: false }));
    expectListVisible(view.container);
    expect(messageRuleGroupsApi.list).toHaveBeenCalledTimes(2);
  });

  it.each(["SERVICE_RECORD_REMINDER", "SERVICE_RECORD_MISSED_DATES"] as const)("never opens the editor for the system rule %s, even from a deep link", async (templateKey) => {
    mockSearchParams = new URLSearchParams({ item: "rule-uuid-reminder" });
    mockRules = [{ ...createRule("rule-uuid-reminder"), branchId: null, recipientType: "PRIMARY_EMPLOYEE", templateKey }];
    const view = render(<MessagesTriggersPage />);

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/messages/automation", { scroll: false }));
    expect(screen.queryByText("규칙 편집 화면")).not.toBeInTheDocument();
    expectListVisible(view.container);
  });

  it("uses the shared sliding card and list pane for mobile automation", () => {
    const { container } = render(<MessagesTriggersPage />);

    const content = container.querySelector<HTMLElement>('[data-slot="messages-content"]');
    const navigation = screen.getByRole("navigation", { name: "메시지 기능" });

    expect(content?.firstElementChild).toBe(navigation);
    expect(container.querySelector('[data-source-component="SlidingCard"]')).toBeInTheDocument();
    expect(container.querySelector('[data-component="mobile_messages_automation_page_screen_content_sliding-card_stage_list-pane"]'))
      .toContainElement(screen.getByTestId("message-trigger-list"));
  });

  it("routes creation into the shared sliding detail pane", () => {
    const view = render(<MessagesTriggersPage />);

    fireEvent.click(screen.getByRole("button", { name: "+ 규칙" }));
    expect(mockPush).toHaveBeenCalledWith("?item=new", { scroll: false });

    mockSearchParams = new URLSearchParams({ item: "new" });
    view.rerender(<MessagesTriggersPage />);

    expect(screen.getByText("규칙 편집 화면")).toBeInTheDocument();
    expect(screen.getByText("규칙 편집 화면"))
      .toHaveAttribute("data-component", "mobile_messages_automation_page_screen_content_sliding-card_stage_detail-pane_body_new-rule_editor");
    expectDetailVisible(view.container);
  });

  it("routes a selected rule into its detail and returns with history", () => {
    mockRules = [createRule()];
    const view = render(<MessagesTriggersPage />);

    fireEvent.click(screen.getByRole("button", { name: "규칙 편집 열기" }));
    expect(mockPush).toHaveBeenCalledWith("?item=rule-1", { scroll: false });

    mockSearchParams = new URLSearchParams({ item: "rule-1" });
    view.rerender(<MessagesTriggersPage />);
    expectDetailVisible(view.container);
    fireEvent.click(screen.getByRole("button", { name: "자동 전송 목록으로 돌아가기" }));

    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it("asks in one paragraph before leaving a dirty rule", () => {
    mockRules = [createRule()];
    mockSearchParams = new URLSearchParams({ item: "rule-1" });
    render(<MessagesTriggersPage />);
    fireEvent.click(screen.getByRole("button", { name: "규칙 수정" }));
    fireEvent.click(screen.getByRole("button", { name: "자동 전송 목록으로 돌아가기" }));

    const dialog = screen.getByRole("dialog", { name: "변경 내용을 취소할까요?" });
    expect(dialog).toHaveAccessibleDescription("저장하지 않은 변경 내용은 취소됩니다. 변경 내용을 취소할까요?");
    expect(screen.getByText("저장하지 않은 변경 내용은 취소됩니다. 변경 내용을 취소할까요?")).toHaveClass("text-balance");
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it.each(["new", "rule-1"])(
    "keeps the list usable and removes a denied %s deep link",
    (item) => {
      mockRules = item === "new" ? [] : [createRule()];
      mockSearchParams = new URLSearchParams({ item });
      mockUseGetAuthUser.mockReturnValue({
        data: { branchId: "branch-1", role: "user", branchRole: "user" },
        isPending: false,
        isLoading: false,
        isFetching: false,
        isError: false,
      });

      const { container } = render(<MessagesTriggersPage />);

      expectListVisible(container);
      expect(screen.queryByText("규칙 편집 화면")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "+ 규칙" })).not.toBeInTheDocument();
      expect(mockReplace).toHaveBeenCalledWith("/messages/automation", { scroll: false });
    },
  );

  it.each([
    ["pending", { data: undefined, isPending: true, isLoading: true, isFetching: true, isError: false }],
    ["loading", { data: undefined, isPending: false, isLoading: true, isFetching: true, isError: false }],
    ["error", { data: null, isPending: false, isLoading: false, isFetching: false, isError: true }],
  ])("keeps a deep link closed without clearing it while authority is %s", (_label, query) => {
    mockRules = [createRule()];
    mockSearchParams = new URLSearchParams({ item: "rule-1" });
    mockUseGetAuthUser.mockReturnValue(query);

    const { container, rerender } = render(<MessagesTriggersPage />);

    expectListVisible(container);
    expect(mockReplace).not.toHaveBeenCalled();

    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "manager" },
      isPending: false,
      isLoading: false,
      isFetching: false,
      isError: false,
    });
    rerender(<MessagesTriggersPage />);

    expectDetailVisible(container);
    expect(screen.getByText("규칙 편집 화면")).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("reserves settings while authority is loading and only mounts policy controls for a manager", () => {
    const manager = { branchId: "branch-1", role: "user", branchRole: "manager" };
    mockUseGetAuthUser.mockReturnValue({ isPending: true });
    const { rerender } = render(<MessagesTriggersPage />);
    expect(screen.getByTestId("automation-settings-placeholder")).toBeInTheDocument();
    expect(screen.queryByTestId("client-registration-policy")).not.toBeInTheDocument();

    mockUseGetAuthUser.mockReturnValue({ data: manager });
    rerender(<MessagesTriggersPage />);
    expect(screen.queryByTestId("automation-settings-placeholder")).not.toBeInTheDocument();
    expect(screen.getByTestId("client-registration-policy")).toBeInTheDocument();

    mockUseGetAuthUser.mockReturnValue({ data: manager, isFetching: true });
    rerender(<MessagesTriggersPage />);
    expect(screen.getByTestId("automation-settings-placeholder")).toBeInTheDocument();
    expect(screen.queryByTestId("client-registration-policy")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ 규칙" })).not.toBeInTheDocument();

    mockUseGetAuthUser.mockReturnValue({ data: { ...manager, branchRole: "staff" } });
    rerender(<MessagesTriggersPage />);
    expect(screen.queryByTestId("automation-settings-placeholder")).not.toBeInTheDocument();
    expect(screen.queryByTestId("client-registration-policy")).not.toBeInTheDocument();
  });

  it("keeps an authorized detail open during refetch and closes it after demotion", () => {
    mockRules = [createRule()];
    mockSearchParams = new URLSearchParams({ item: "rule-1" });
    const view = render(<MessagesTriggersPage />);
    expectDetailVisible(view.container);

    mockReplace.mockReset();
    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "manager" },
      isPending: false,
      isLoading: false,
      isFetching: true,
      isError: false,
    });
    view.rerender(<MessagesTriggersPage />);

    expectDetailVisible(view.container);
    expect(mockReplace).not.toHaveBeenCalled();

    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "manager" },
      isPending: false,
      isLoading: false,
      isFetching: false,
      isError: true,
    });
    view.rerender(<MessagesTriggersPage />);

    expectListVisible(view.container);
    expect(mockReplace).not.toHaveBeenCalled();

    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "manager" },
      isPending: false,
      isLoading: false,
      isFetching: false,
      isError: false,
    });
    view.rerender(<MessagesTriggersPage />);
    expectDetailVisible(view.container);

    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "user" },
      isPending: false,
      isLoading: false,
      isFetching: false,
      isError: false,
    });
    view.rerender(<MessagesTriggersPage />);

    expectListVisible(view.container);
    expect(mockReplace).toHaveBeenCalledWith("/messages/automation", { scroll: false });
  });

  it("waits for a rule refetch before removing an invalid manager deep link", () => {
    mockSearchParams = new URLSearchParams({ item: "missing-rule" });
    mockRulesQuery = {
      data: [],
      isError: false,
      isLoading: false,
      isFetching: true,
    };

    const view = render(<MessagesTriggersPage />);

    expectListVisible(view.container);
    expect(mockReplace).not.toHaveBeenCalled();

    mockRulesQuery = {
      data: [],
      isError: false,
      isLoading: false,
      isFetching: false,
    };
    view.rerender(<MessagesTriggersPage />);

    expect(mockReplace).toHaveBeenCalledWith("/messages/automation", { scroll: false });
  });

  it("fails closed when a manager refetch keeps stale data with an error", () => {
    mockRules = [createRule()];
    mockSearchParams = new URLSearchParams({ item: "rule-1" });
    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "manager" },
      isPending: false,
      isLoading: false,
      isFetching: true,
      isError: true,
    });

    const view = render(<MessagesTriggersPage />);

    expectListVisible(view.container);
    expect(mockReplace).not.toHaveBeenCalled();

    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "manager" },
      isPending: false,
      isLoading: false,
      isFetching: false,
      isError: false,
    });
    view.rerender(<MessagesTriggersPage />);

    expectDetailVisible(view.container);
    expect(mockReplace).not.toHaveBeenCalled();

    mockUseGetAuthUser.mockReturnValue({
      data: { branchId: "branch-1", role: "user", branchRole: "user" },
      isPending: false,
      isLoading: false,
      isFetching: false,
      isError: false,
    });
    view.rerender(<MessagesTriggersPage />);

    expectListVisible(view.container);
    expect(mockReplace).toHaveBeenCalledWith("/messages/automation", { scroll: false });
  });
  it("opens the selected group from an actual branch-scoped response without rendering child detail rows", async () => {
    const primary = { ...createRule("child-primary"), groupId: "group-both", recipientType: "PRIMARY_EMPLOYEE" as const, templateKey: "CAREGIVER_SERVICE_START_NOTICE" as const };
    const secondary = { ...primary, id: "child-secondary", recipientType: "SECONDARY_EMPLOYEE" as const };
    const group: MessageTriggerRuleGroupView = { id: "group-both", branchId: "branch-1", name: "주보조 안내", recipientMode: "BOTH_EMPLOYEES", version: 3, createdAt: "2026-11-01", updatedAt: "2026-11-01", deletedAt: null, rules: [primary, secondary], eventType: "SERVICE_START", offsetType: "BEFORE_DAYS", offsetDays: 7, sendTime: "09:00", targetClientStatus: "all", retryOnFailure: true, isActive: true, recipientTemplates: { PRIMARY_EMPLOYEE: "CAREGIVER_SERVICE_START_NOTICE", SECONDARY_EMPLOYEE: "CAREGIVER_SERVICE_START_NOTICE" } };
    jest.mocked(messageRuleGroupsApi.list).mockResolvedValue({ groups: [group], standaloneRules: [] });
    mockGroups = [group];
    mockSearchParams = new URLSearchParams({ item: "group-both" });
    const view = render(<MessagesTriggersPage />, { seedGroups: false });
    await waitFor(() => expectDetailVisible(view.container));
    expect(screen.getByText("규칙 편집 화면")).toHaveAttribute("data-component", "mobile_messages_automation_page_screen_content_sliding-card_stage_detail-pane_body_rule-group-both_editor");
    expect(messageRuleGroupsApi.list).toHaveBeenCalledWith("branch-1");
    expect(mockReplace).not.toHaveBeenCalled();
  });

});
