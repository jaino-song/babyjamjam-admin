import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";

import { MessagesPermissionGuard, useMessagesPermissionGuard } from "../MessagesPermissionGuard";
import { settingsApi } from "@/services/api";

const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockPathname = "/messages/new";

jest.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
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

function renderGuard({ settingsObserver = false, onState }: {
  settingsObserver?: boolean;
  onState?: (state: ReturnType<typeof useMessagesPermissionGuard>) => void;
} = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      {settingsObserver && <EnabledApprovalObserver />}
      <MessagesPermissionGuard>
        <PermissionProbe onState={onState} />
        <div data-component="messages-route-child" data-testid="messages-route-child">
          child
        </div>
      </MessagesPermissionGuard>
    </QueryClientProvider>,
  );
}

describe("MessagesPermissionGuard", () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
    mockPathname = "/messages/templates";
    mockGetMessageSenderApproval.mockReset();
    mockGetMessageSenderApproval.mockResolvedValue({
      approvalStatus: "not_requested",
      isApproved: false,
      canRequest: true,
      requestedAt: null,
      approvedAt: null,
    });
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

    renderGuard();

    expect(
      await screen.findByRole("status", { name: "아가잼잼을 불러오는 중" }),
    ).toHaveAttribute("data-component", "mobile_messages_permission-guard_loading");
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
