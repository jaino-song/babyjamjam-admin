import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Suspense, type ReactNode } from "react";

import { MessagesPermissionGuard, useMessagesPermissionGuard } from "../MessagesPermissionGuard";
import EditSystemTemplatePage from "../system-templates/[templateKey]/page";
import NewTemplatePage from "../templates/new/page";
import { useSystemTemplate } from "@/features/system-templates/hooks";
import type { BranchRoleAuthQuery } from "@/lib/auth/branch-role-policy";
import { rememberLayoutCount } from "@/lib/layout-count-hint";
import { settingsApi } from "@/services/api";

const mockBack = jest.fn();
const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockPathname = "/messages/new";
let mockAuthQuery: BranchRoleAuthQuery;

jest.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ back: mockBack, push: mockPush, replace: mockReplace }),
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => mockAuthQuery,
}));

jest.mock("@/features/system-templates/hooks", () => ({
  useSystemTemplate: jest.fn(),
}));

jest.mock("@/services/api", () => ({
  settingsApi: {
    getMessageSenderApproval: jest.fn(),
  },
}));

const mockGetMessageSenderApproval = settingsApi.getMessageSenderApproval as jest.Mock;

function PermissionProbe({ onState }: { onState?: (state: ReturnType<typeof useMessagesPermissionGuard>) => void }) {
  const state = useMessagesPermissionGuard();
  onState?.(state);
  return <output data-testid="permission-state">{JSON.stringify(state)}</output>;
}

function EnabledApprovalObserver() {
  useQuery({ queryKey: ["settings", "message-sender-approval"], queryFn: settingsApi.getMessageSenderApproval });
  return null;
}

function renderGuard({ settingsObserver = false, onState, routeChild }: {
  settingsObserver?: boolean;
  onState?: (state: ReturnType<typeof useMessagesPermissionGuard>) => void;
  routeChild?: () => ReactNode;
} = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  const tree = () => (
    <QueryClientProvider client={queryClient}>
      {settingsObserver && <EnabledApprovalObserver />}
      <MessagesPermissionGuard>
        <PermissionProbe onState={onState} />
        <div data-component="messages-route-child" data-testid="messages-route-child">
          child
        </div>
        {routeChild?.()}
      </MessagesPermissionGuard>
    </QueryClientProvider>
  );
  const result = render(tree());
  return { ...result, refresh: () => result.rerender(tree()) };
}

function holdApproval() {
  let resolveApproval!: (value: { isApproved: boolean }) => void;
  mockGetMessageSenderApproval.mockReturnValue(new Promise(resolve => { resolveApproval = resolve; }));
  return () => act(async () => { resolveApproval({ isApproved: true }); });
}

describe("MessagesPermissionGuard", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.cookie = "selected_branch_id=; Max-Age=0; path=/";
    mockBack.mockClear();
    mockPush.mockClear();
    mockReplace.mockClear();
    mockPathname = "/messages/templates";
    mockAuthQuery = { data: { branchRole: "staff" } };
    jest.mocked(useSystemTemplate).mockReset();
    mockGetMessageSenderApproval.mockReset();
    mockGetMessageSenderApproval.mockResolvedValue({
      approvalStatus: "not_requested",
      isApproved: false,
      canRequest: true,
      requestedAt: null,
      approvedAt: null,
    });
  });

  it.each([
    ["manager", { data: { branchRole: "manager" } }, true],
    ["nonmanager", { data: { role: "manager", branchRole: "staff" } }, false],
    ["unsettled branch role", { data: { branchRole: "manager" }, isFetching: true }, false],
  ] satisfies Array<[string, BranchRoleAuthQuery, boolean]>)(
    "keeps automation pending controls consistent for %s",
    (_role, authQuery, showsManagement) => {
      mockPathname = "/messages/automation";
      mockAuthQuery = authQuery;
      holdApproval();
      renderGuard();

      expect(screen.getByRole("heading", { name: "자동 전송" })).toBeInTheDocument();
      expect(screen.getByRole("status", { name: "메시지 발송 권한 확인 중" })).toBeInTheDocument();
      expect(screen.queryByTestId("messages-route-child")).not.toBeInTheDocument();
      if (showsManagement) {
        expect(screen.getByRole("button", { name: "+ 규칙" })).toBeDisabled();
        expect(screen.getByText("고객 자동 등록")).toBeVisible();
        expect(screen.getByText("인사 문자 자동 발송")).toBeVisible();
      } else {
        expect(screen.queryByRole("button", { name: "+ 규칙" })).not.toBeInTheDocument();
        expect(screen.queryByText("고객 자동 등록")).not.toBeInTheDocument();
        expect(screen.queryByText("인사 문자 자동 발송")).not.toBeInTheDocument();
      }
      expect(screen.queryByRole("switch")).not.toBeInTheDocument();
      for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
    },
  );

  it("keeps only the settings heading and neutral rows while the branch role is pending or refetching", () => {
    mockPathname = "/messages/automation";
    mockAuthQuery = { isPending: true };
    holdApproval();
    const { container, refresh } = renderGuard();
    const settingsSection = () => container.querySelector('[data-slot="automation-settings"]');
    const heading = screen.getByRole("heading", { name: "설정" });
    const expectNeutralSettings = () => {
      const section = settingsSection();
      expect(screen.getByRole("heading", { name: "설정" })).toBe(heading);
      expect(heading).toBeVisible();
      expect(section).toContainElement(heading);
      expect(section).toHaveTextContent(/^설정$/);
      const rows = section?.querySelectorAll('[data-slot="settings-row-layout"]');
      expect(rows).toHaveLength(2);
      for (const row of rows ?? []) {
        expect(row).toHaveAttribute("data-source-component", "SettingsRowsSkeleton");
        expect(row.closest('[aria-hidden="true"]')).toBeInTheDocument();
        expect(row).toHaveTextContent(/^$/);
      }
      expect(section?.querySelector(
        'a[href], button, input, select, textarea, label, [role], [tabindex], [contenteditable], [aria-label], [aria-labelledby], [aria-describedby], [title]',
      )).toBeNull();
      expect(screen.queryByText("+ 규칙")).not.toBeInTheDocument();
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
      expect(screen.queryByTestId("messages-route-child")).not.toBeInTheDocument();
    };

    expectNeutralSettings();
    const rules = container.querySelectorAll('[data-component$="_items_loading_row"]');
    expect(rules).toHaveLength(5);
    for (const row of rules) expect(row).toHaveClass("automationRule");

    mockAuthQuery = { data: { role: "owner" } };
    refresh();
    expect(screen.getByRole("heading", { name: "설정" })).toBe(heading);
    expect(screen.getByText("고객 자동 등록")).toBeVisible();
    expect(screen.getByText("인사 문자 자동 발송")).toBeVisible();
    expect(screen.getByRole("button", { name: "+ 규칙" })).toBeDisabled();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();

    mockAuthQuery = { data: { role: "owner" }, isFetching: true };
    refresh();
    expectNeutralSettings();

    mockAuthQuery = { data: { branchRole: "staff" } };
    refresh();
    expect(settingsSection()).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "설정" })).not.toBeInTheDocument();
    expect(screen.queryByText("+ 규칙")).not.toBeInTheDocument();
  });

  it("matches the create template frame while keeping navigation disabled during approval", async () => {
    mockPathname = "/messages/templates/new";
    const approve = holdApproval();
    const { container } = renderGuard({ routeChild: () => <NewTemplatePage /> });
    const frame = () => container.querySelector('[data-component="mobile_messages_templates_new_page"]');
    const paper = () => within(frame() as HTMLElement).getByTestId("ContentPaper");

    expect(frame()).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "메시지 발송 권한 확인 중" })).toBeInTheDocument();
    expect(paper()).toHaveTextContent("데스크톱에서 작성하세요");
    expect(paper()).not.toHaveClass("animate-fade-in");
    expect(screen.getByRole("button", { name: "템플릿 목록으로 돌아가기" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "템플릿 목록으로" })).toBeDisabled();
    expect(screen.queryByRole("navigation", { name: "메시지 기능" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByTestId("messages-route-child")).not.toBeInTheDocument();

    await approve();
    expect(await screen.findByRole("link", { name: "템플릿 목록으로 돌아가기" })).toHaveAttribute("href", "/messages/templates");
    expect(paper()).toHaveTextContent("데스크톱에서 작성하세요");
    expect(paper()).not.toHaveClass("animate-fade-in");
  });

  it("uses the system template detail frame across approval and template loading", async () => {
    mockPathname = "/messages/system-templates/welcome";
    const approve = holdApproval();
    const template = { templateKey: "welcome", name: "신규 고객 안내", description: "안내 설명", content: "안녕하세요" };
    const params = Promise.resolve({ templateKey: "welcome" });
    const templateQuery = { branchId: "branch-1", isLoading: true };
    const mockTemplateQuery = jest.mocked(useSystemTemplate);
    mockTemplateQuery.mockReturnValue(templateQuery as ReturnType<typeof useSystemTemplate>);
    const { refresh } = renderGuard({
      routeChild: () => (
        <Suspense fallback={null}>
          <EditSystemTemplatePage params={params} />
        </Suspense>
      ),
    });

    const pendingDialog = screen.getByRole("dialog", { name: "시스템 템플릿" });
    expect(within(pendingDialog).getByRole("button", { name: "상세 닫기" })).toBeDisabled();
    expect(within(pendingDialog).getByRole("button", { name: "이 템플릿으로 보내기" })).toBeDisabled();
    expect(within(pendingDialog).getByText("메시지 내용")).toBeVisible();
    expect(within(pendingDialog).getByRole("status", { name: "메시지 발송 권한 확인 중" })).toBeInTheDocument();
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
    expect(screen.queryByRole("navigation", { name: "메시지 기능" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(mockTemplateQuery).not.toHaveBeenCalled();

    await approve();
    const loadingStatus = await screen.findByRole("status", { name: "시스템 템플릿을 불러오는 중" });
    const dialog = screen.getByRole("dialog", { name: "시스템 템플릿" });
    const close = within(dialog).getByRole("button", { name: "상세 닫기" });
    const send = within(dialog).getByRole("button", { name: "이 템플릿으로 보내기" });
    const content = within(dialog).getByText("메시지 내용");
    expect(dialog).toContainElement(loadingStatus);
    expect(close).toBeEnabled();
    expect(send).toBeDisabled();

    mockTemplateQuery.mockReturnValue({ ...templateQuery, isLoading: false, data: template } as ReturnType<typeof useSystemTemplate>);
    refresh();

    expect(screen.getByRole("dialog", { name: template.name })).toBe(dialog);
    expect(within(dialog).getByRole("button", { name: "상세 닫기" })).toBe(close);
    expect(within(dialog).getByRole("button", { name: "이 템플릿으로 보내기" })).toBe(send);
    expect(within(dialog).getByText("메시지 내용")).toBe(content);
    expect(within(dialog).getByText(template.content)).toBeVisible();
    fireEvent.click(send);
    expect(mockPush).toHaveBeenCalledWith("/messages/new?template=welcome&body=%EC%95%88%EB%85%95%ED%95%98%EC%84%B8%EC%9A%94");
    fireEvent.click(close);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it("offers a retry in the same system template detail frame after a load failure", async () => {
    mockPathname = "/messages/system-templates/welcome";
    mockGetMessageSenderApproval.mockResolvedValue({ isApproved: true });
    const params = Promise.resolve({ templateKey: "welcome" });
    const refetch = jest.fn();
    jest.mocked(useSystemTemplate).mockReturnValue({
      branchId: "branch-1",
      isError: true,
      error: new Error("template unavailable"),
      refetch,
    } as unknown as ReturnType<typeof useSystemTemplate>);
    renderGuard({
      routeChild: () => (
        <Suspense fallback={null}>
          <EditSystemTemplatePage params={params} />
        </Suspense>
      ),
    });

    expect(await screen.findByText("템플릿을 불러오지 못했습니다")).toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "시스템 템플릿" });
    expect(within(dialog).queryByRole("button", { name: "이 템플릿으로 보내기" })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the existing edit template pending frame", () => {
    mockPathname = "/messages/templates/123/edit";
    holdApproval();
    renderGuard();

    expect(screen.getByRole("status", { name: "메시지 발송 권한 확인 중" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "템플릿 목록으로 돌아가기" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "이 템플릿으로 보내기" })).toBeDisabled();
    expect(screen.queryByRole("navigation", { name: "메시지 기능" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("messages-route-child")).not.toBeInTheDocument();
  });

  it("shows the approval modal for /messages child routes without message permission", async () => {
    mockPathname = "/messages/templates";

    renderGuard();

    const dialog = await screen.findByRole("dialog", { name: "메시지 전송 권한이 필요합니다." });
    expect(dialog).toHaveAccessibleDescription("메시지 전송 권한이 필요합니다. 문자 발신번호 승인 신청을 완료해야 메시지를 발송할 수 있습니다.");

    const modalHeader = document.querySelector(
      '[data-component="mobile_messages_sender-approval-modal_panel_header"]',
    );
    expect(modalHeader).toHaveClass("text-center");
    expect(modalHeader).not.toHaveClass("text-left");

    fireEvent.click(screen.getByRole("button", { name: "신청하기" }));

    expect(mockPush).toHaveBeenCalledWith("/messages/settings");
  });

  it("hides the protected message page while checking sender approval", async () => {
    const pendingApproval = {
      approvalStatus: "not_requested" as const,
      isApproved: false,
      canRequest: true,
      requestedAt: null,
      approvedAt: null,
    };
    let resolveApproval: (value: typeof pendingApproval) => void = () => undefined;
    mockGetMessageSenderApproval.mockReturnValue(
      new Promise<typeof pendingApproval>((resolve) => {
        resolveApproval = resolve;
      }),
    );

    const { container } = renderGuard();

    expect(screen.getByRole("status", { name: "메시지 발송 권한 확인 중" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "메시지 기능" });
    expect(nav).toHaveTextContent("템플릿");
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
    expect(container.querySelector('[data-source-component="ListCardBody"] [data-slot="list-item"]')).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("메시지 권한 확인 중...")).not.toBeInTheDocument();
    expect(screen.queryByTestId("messages-route-child")).not.toBeInTheDocument();

    resolveApproval(pendingApproval);

    expect(await screen.findByText("메시지 전송 권한이 필요합니다.")).toBeInTheDocument();
    expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
  });

  it("allows /messages/new without approval and keeps the approval modal closed", async () => {
    mockPathname = "/messages/new";

    renderGuard();

    expect(await screen.findByTestId("messages-route-child")).toBeInTheDocument();
    await waitFor(() => {
      expect(mockGetMessageSenderApproval).toHaveBeenCalled();
    });
    expect(screen.queryByText("메시지 전송 권한이 필요합니다.")).not.toBeInTheDocument();
  });

  it("renders /messages/new immediately instead of the launch screen while checking approval", async () => {
    mockPathname = "/messages/new";
    const pendingApproval = {
      approvalStatus: "not_requested" as const,
      isApproved: false,
      canRequest: true,
      requestedAt: null,
      approvedAt: null,
    };
    let resolveApproval: (value: typeof pendingApproval) => void = () => undefined;
    mockGetMessageSenderApproval.mockReturnValue(
      new Promise<typeof pendingApproval>((resolve) => {
        resolveApproval = resolve;
      }),
    );

    renderGuard();

    // The form shell must be visible right away;
    // the old full-screen logo loader is reserved for the other routes.
    expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: "아가잼잼을 불러오는 중" }),
    ).not.toBeInTheDocument();

    resolveApproval(pendingApproval);

    await waitFor(() => {
      expect(screen.queryByText("메시지 전송 권한이 필요합니다.")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
  });

  it.each(["/messages/compose", "/messages/new"])("renders %s immediately, queries approval and stays modal-free on denial", async (pathname) => {
    mockPathname = pathname;
    let resolveApproval!: (value: { isApproved: boolean }) => void;
    mockGetMessageSenderApproval.mockReturnValue(new Promise(resolve => { resolveApproval = resolve; }));
    renderGuard();
    expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
    expect(screen.getByTestId("permission-state")).toHaveTextContent('"isLoading":true');
    expect(screen.queryByRole("status", { name: "아가잼잼을 불러오는 중" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockGetMessageSenderApproval).toHaveBeenCalledTimes(1);
    await act(async () => { resolveApproval({ isApproved: false }); });
    await waitFor(() => expect(screen.getByTestId("permission-state")).toHaveTextContent('"needsSenderApproval":true'));
    expect(screen.getByTestId("permission-state")).toHaveTextContent('"isLoading":false');
    expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("allows approved compose", async () => {
    mockPathname = "/messages/compose";
    mockGetMessageSenderApproval.mockResolvedValue({ isApproved: true });
    renderGuard();
    await waitFor(() => expect(screen.getByTestId("permission-state")).toHaveTextContent('"isLoading":false'));
    expect(screen.getByTestId("permission-state")).toHaveTextContent('"needsSenderApproval":false');
    expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each(["/messages/compose", "/messages/new"])("denies send after no-data approval failure on %s without a modal", async (pathname) => {
    mockPathname = pathname;
    mockGetMessageSenderApproval.mockRejectedValue(new Error("QA-approval unavailable"));
    renderGuard();
    await waitFor(() => expect(screen.getByTestId("permission-state")).toHaveTextContent('"isLoading":false'));
    expect(screen.getByTestId("permission-state")).toHaveTextContent('"needsSenderApproval":true');
    expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each(["/messages/compose-extra", "/messages/compose/child"])("keeps %s protected", async (pathname) => {
    mockPathname = pathname;
    let resolveApproval!: (value: { isApproved: boolean; canRequest: boolean }) => void;
    mockGetMessageSenderApproval.mockReturnValue(new Promise(resolve => { resolveApproval = resolve; }));
    renderGuard();
    expect(screen.queryByTestId("messages-route-child")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(async () => { resolveApproval({ isApproved: false, canRequest: true }); });
    expect(await screen.findByText("메시지 전송 권한이 필요합니다.")).toBeInTheDocument();
  });

  it.each([true, false])("settings shares an enabled observer without permitting unknown approval; approved=%s", async (isApproved) => {
    mockPathname = "/messages/settings";
    let resolveApproval!: (value: { isApproved: boolean }) => void;
    mockGetMessageSenderApproval.mockReturnValue(new Promise(resolve => { resolveApproval = resolve; }));
    const onState = jest.fn();
    renderGuard({ settingsObserver: true, onState });
    expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
    expect(screen.getByTestId("permission-state")).toHaveTextContent('"isLoading":true');
    expect(onState.mock.calls.every(([state]) => state.isLoading || state.needsSenderApproval)).toBe(true);
    expect(mockGetMessageSenderApproval).toHaveBeenCalledTimes(1);
    await act(async () => { resolveApproval({ isApproved }); });
    await waitFor(() => expect(screen.getByTestId("permission-state")).toHaveTextContent('"isLoading":false'));
    expect(screen.getByTestId("permission-state")).toHaveTextContent(`"needsSenderApproval":${!isApproved}`);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockGetMessageSenderApproval).toHaveBeenCalledTimes(1);
  });

  it("routes to /all when the approval modal cancel button is clicked", async () => {
    renderGuard();

    expect(await screen.findByText("메시지 전송 권한이 필요합니다.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "취소" }));

    expect(mockReplace).toHaveBeenCalledWith("/all");
  });

  it("keeps the approval modal open when the backdrop is clicked", async () => {
    renderGuard();

    expect(await screen.findByText("메시지 전송 권한이 필요합니다.")).toBeInTheDocument();

    const backdrop = document.querySelector(
      '[data-component="mobile_messages_sender-approval-modal_overlay"]',
    );
    expect(backdrop).toBeInTheDocument();

    fireEvent.pointerDown(backdrop as Element);
    fireEvent.click(backdrop as Element);

    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.getByText("메시지 전송 권한이 필요합니다.")).toBeInTheDocument();
  });

  it("shows the permission-only modal when the account cannot request message approval", async () => {
    mockGetMessageSenderApproval.mockResolvedValue({
      approvalStatus: "not_requested",
      isApproved: false,
      canRequest: false,
      requestedAt: null,
      approvedAt: null,
    });

    renderGuard();

    expect(await screen.findByText("지점장 또는 매니저 권한이 필요합니다.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "확인" }));

    expect(mockReplace).toHaveBeenCalledWith("/all");
  });

  it("shows a confirm-only pending modal when message approval is waiting", async () => {
    mockGetMessageSenderApproval.mockResolvedValue({
      approvalStatus: "pending",
      isApproved: false,
      canRequest: true,
      requestedAt: "2026-06-05T00:00:00.000Z",
      approvedAt: null,
    });

    renderGuard();

    expect(await screen.findByText("메시지 발송 신청 승인 대기중 입니다.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "확인" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "신청하기" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "확인" }));

    expect(mockReplace).toHaveBeenCalledWith("/all");
  });

  it.each(["/messages/settings", "/messages/sender-approval"])(
    "does not block the settings route %s",
    async (pathname) => {
      mockPathname = pathname;

      renderGuard();

      expect(screen.getByTestId("messages-route-child")).toBeInTheDocument();
      expect(screen.getByTestId("permission-state")).toHaveTextContent('"needsSenderApproval":true');

      await waitFor(() => {
        expect(mockGetMessageSenderApproval).not.toHaveBeenCalled();
      });
      expect(
        screen.queryByText("메시지 전송 권한이 필요합니다."),
      ).not.toBeInTheDocument();
    },
  );

  it.each([[null, 0], [2, 2]] as const)("reserves upcoming history rows during approval with hint %s", async (hint, rows) => {
    mockPathname = "/messages/history";
    const branch = "qa-branch";
    document.cookie = `selected_branch_id=${branch}; path=/`;
    if (hint !== null) rememberLayoutCount(`messages-upcoming:${branch}`, hint);
    const approve = holdApproval();

    const { container } = renderGuard();

    expect(screen.getByRole("status", { name: "메시지 발송 권한 확인 중" })).toBeInTheDocument();
    expect(container.querySelectorAll('[data-component*="_body_upcoming_row-"][data-source-component="MessageHistoryRowSkeleton"]')).toHaveLength(rows);
    expect(container.querySelectorAll('[data-component*="_body_past_row-"][data-source-component="MessageHistoryRowSkeleton"]')).toHaveLength(4);
    expect(screen.queryByTestId("messages-route-child")).not.toBeInTheDocument();

    await approve();
    expect(await screen.findByTestId("messages-route-child")).toBeInTheDocument();
  });

  it("gates /messages/history behind sender approval, just like other protected routes", async () => {
    // /messages/history is the merged 발송 예정/발송 기록 screen. It used to be
    // read-only-exempt; that exemption was the bug this test now guards
    // against — the nav already disabled it for unapproved senders, but a
    // direct URL visit skipped the check entirely.
    mockPathname = "/messages/history";

    renderGuard();

    const dialog = await screen.findByRole("dialog", { name: "메시지 전송 권한이 필요합니다." });
    expect(dialog).toHaveAccessibleDescription("메시지 전송 권한이 필요합니다. 문자 발신번호 승인 신청을 완료해야 메시지를 발송할 수 있습니다.");
    await waitFor(() => {
      expect(mockGetMessageSenderApproval).toHaveBeenCalled();
    });
  });

  it("shows /messages/history once sender approval is granted", async () => {
    mockPathname = "/messages/history";
    mockGetMessageSenderApproval.mockResolvedValue({
      approvalStatus: "approved",
      isApproved: true,
      canRequest: true,
      requestedAt: "2026-06-01T00:00:00.000Z",
      approvedAt: "2026-06-02T00:00:00.000Z",
    });

    renderGuard();

    expect(await screen.findByTestId("messages-route-child")).toBeInTheDocument();
    expect(screen.queryByText("메시지 전송 권한이 필요합니다.")).not.toBeInTheDocument();
  });
});
