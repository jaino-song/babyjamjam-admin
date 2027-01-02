import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { AgentTask } from "@babyjamjam/shared/agent";
import type { MobileAgentError } from "@/hooks/useAgentChat";
import { AgentMobileShell } from "./AgentMobileShell";

if (typeof globalThis.ResizeObserver === "undefined") {
    Object.defineProperty(globalThis, "ResizeObserver", {
        configurable: true,
        value: class ResizeObserverMock {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    });
}

jest.mock("next/navigation", () => ({ usePathname: () => "/agent" }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ name: "관리자", branchName: "개발QA점" }) }));
jest.mock("@/components/app/notifications/NotificationBell", () => ({
    NotificationBell: (props: { "data-component"?: string; disabled?: boolean }) => <button {...props} aria-label="알림 열기" />,
}));

const mockSendMessage = jest.fn();
const mockRefreshTask = jest.fn();
const mockMessages: unknown[] = [];
let mockErrorState: MobileAgentError | null = null;
let mockSessionRestoring = false;
let mockTask: AgentTask | null = null;
let mockTaskNeedsReconciliation = false;
let mockDiscovery = "enabled";
const mockSelectSession = jest.fn();
const mockDeleteSession = jest.fn();
const mockResetBranch = jest.fn();
const mockNow = new Date();
const mockDate = (days: number) => {
    const date = new Date(mockNow);
    date.setDate(date.getDate() - days);
    return date.toISOString();
};

jest.mock("@/hooks/useAgentChat", () => ({
    AGENT_DISCOVERY_ERROR_MESSAGE: "AI 운영 코파일럿을 준비하지 못했습니다.",
    useAgentCapabilities: () => mockDiscovery,
    useAgentChat: () => ({
        messages: mockMessages,
        status: "ready",
        errorState: mockErrorState,
        sendMessage: mockSendMessage,
        stop: jest.fn(),
        resetBranch: mockResetBranch,
        sessions: [
            { id: "session-old", title: "이전 대화", updatedAt: mockDate(10) },
            { id: "session-a", title: "첫 대화", updatedAt: mockDate(0) },
            { id: "session-week", title: "최근 대화", updatedAt: mockDate(3) },
        ],
        currentSessionId: "session-a",
        sessionRestoring: mockSessionRestoring,
        selectSession: mockSelectSession,
        deleteSession: mockDeleteSession,
        approveAction: jest.fn(),
        rejectAction: jest.fn(),
        submitStructuredForm: jest.fn(),
        submitFeedback: jest.fn(),
        task: mockTask,
        taskNeedsReconciliation: mockTaskNeedsReconciliation,
        refreshTask: mockRefreshTask,
        commandTask: jest.fn(),
    }),
}));

describe("AgentMobileShell drawer accessibility", () => {
    beforeEach(() => {
        mockDiscovery = "enabled";
        mockSelectSession.mockClear();
        mockDeleteSession.mockClear();
        mockResetBranch.mockClear();
        mockMessages.length = 0;
        mockErrorState = null;
        mockSessionRestoring = false;
        mockSendMessage.mockClear();
        mockRefreshTask.mockClear();
        mockTask = null;
        mockTaskNeedsReconciliation = false;
    });

    it("reuses the shell greeting and branch between the menu and compose/bell actions", () => {
        render(<AgentMobileShell />);
        const header = screen.getByRole("banner");
        expect(header).toHaveAttribute("data-slot", "agent-header");
        expect(header).toHaveAttribute("data-source-component", "V3MobileHeader");
        expect(header).toHaveClass("existing-navbar", "relative");
        expect(header).not.toHaveClass("fixed");
        expect(within(header).getByText("관리자 님")).toBeInTheDocument();
        expect(within(header).getByText("개발QA점")).toBeInTheDocument();
        expect(screen.queryByText("AI 운영 코파일럿")).not.toBeInTheDocument();
        const menu = within(header).getByRole("button", { name: "대화 목록" });
        const compose = within(header).getByRole("button", { name: "새 대화" });
        const bell = within(header).getByRole("button", { name: "알림 열기" });
        expect(within(header).getAllByRole("button")).toEqual([menu, compose, bell]);
        for (const button of [menu, compose]) {
            expect(button).toHaveClass("h-8", "w-8", "relative", "after:-inset-1.5");
        }
        expect(compose.querySelector("svg")).toHaveClass("lucide-square-pen");
        fireEvent.click(compose);
        expect(mockResetBranch).toHaveBeenCalledTimes(1);
        fireEvent.click(menu);
        expect(compose).toBeDisabled();
        const drawer = screen.getByRole("dialog", { name: "대화 목록" });
        const newConversation = within(drawer).getByRole("button", { name: "새 대화" });
        expect(within(drawer).getAllByRole("button")[0]).toBe(newConversation);
        expect(newConversation).toHaveClass("w-full", "rounded-full", "bg-primary");
        expect(newConversation.querySelector("svg")).toHaveClass("lucide-square-pen");
        fireEvent.click(newConversation);
        expect(mockResetBranch).toHaveBeenCalledTimes(2);
        expect(drawer).toHaveAttribute("data-open", "false");
    });

    it("groups real sessions, marks the current session, and closes on scrim tap", async () => {
        const user = userEvent.setup();
        const { container } = render(<AgentMobileShell />);
        await user.click(screen.getByRole("button", { name: "대화 목록" }));
        const drawer = screen.getByRole("dialog", { name: "대화 목록" });
        expect(drawer).toHaveAttribute("data-open", "true");
        expect(Array.from(drawer.querySelectorAll("h2")).map((heading) => heading.textContent)).toEqual(["오늘", "지난 7일", "이전"]);
        expect(screen.getByRole("button", { name: "첫 대화" })).toHaveAttribute("aria-current", "true");
        expect(container.querySelector('[data-slot="agent-session-row"][data-current="true"]')).toHaveTextContent("첫 대화");
        await user.click(screen.getByRole("button", { name: "대화 목록 닫기" }));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(drawer).toHaveAttribute("data-open", "false");
    });

    it("toggles the drawer from the hamburger and traps Tab within its controls", async () => {
        const user = userEvent.setup();
        render(<AgentMobileShell />);
        const menu = screen.getByRole("button", { name: "대화 목록" });
        await user.click(menu);
        await user.tab({ shift: true });
        expect(screen.getByRole("button", { name: "이전 대화 삭제" })).toHaveFocus();
        await user.tab();
        expect(menu).toHaveFocus();
        await user.click(menu);
        expect(menu).toHaveAttribute("aria-expanded", "false");
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("disables the notification bell while the drawer is open and restores it after closing", async () => {
        const user = userEvent.setup();
        render(<AgentMobileShell />);
        const menu = screen.getByRole("button", { name: "대화 목록" });
        const bell = screen.getByRole("button", { name: "알림 열기" });
        expect(bell).toBeEnabled();

        await user.click(menu);
        const drawer = screen.getByRole("dialog", { name: "대화 목록" });
        expect(bell).toBeDisabled();
        await user.click(bell);
        expect(bell).not.toHaveFocus();
        expect(drawer).toHaveAttribute("data-open", "true");
        await user.tab();
        expect(menu).toHaveFocus();
        await user.tab();
        expect(within(drawer).getByRole("button", { name: "새 대화" })).toHaveFocus();

        await user.keyboard("{Escape}");
        expect(bell).toBeEnabled();
        expect(menu).toHaveFocus();
        await user.tab();
        await user.tab();
        expect(bell).toHaveFocus();
    });

    it("preserves selection, deletion, and new conversation actions", async () => {
        const user = userEvent.setup();
        render(<AgentMobileShell />);
        const menu = screen.getByRole("button", { name: "대화 목록" });
        await user.click(menu);
        await user.click(screen.getByRole("button", { name: "최근 대화 삭제" }));
        expect(mockDeleteSession).toHaveBeenCalledWith("session-week");
        await user.click(screen.getByRole("button", { name: "최근 대화" }));
        expect(mockSelectSession).toHaveBeenCalledWith("session-week");
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        await user.click(menu);
        const drawer = screen.getByRole("dialog");
        fireEvent.click(drawer.querySelector('[data-slot="agent-session-new"]')!);
        expect(mockResetBranch).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("shows a safe discovery error and prevents sending a broken chat", () => {
        mockDiscovery = "discovery-error";
        render(<AgentMobileShell />);
        expect(screen.getByRole("alert")).toHaveTextContent("AI 운영 코파일럿을 준비하지 못했습니다.");
        expect(screen.queryByText("무엇을 도와드릴까요?")).not.toBeInTheDocument();
        expect(screen.getByRole("textbox", { name: "질문 입력" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "전송" })).toBeDisabled();
        expect(mockSendMessage).not.toHaveBeenCalled();
    });

    it.each(["loading", "discovery-error"])("disables all session actions during %s while keeping the hamburger usable", async (discovery) => {
        mockDiscovery = discovery;
        const user = userEvent.setup();
        render(<AgentMobileShell />);
        const menu = screen.getByRole("button", { name: "대화 목록" });
        expect(screen.getByRole("button", { name: "새 대화" })).toBeDisabled();
        await user.click(menu);
        const drawer = screen.getByRole("dialog", { name: "대화 목록" });
        const actions = within(drawer).getAllByRole("button");
        expect(actions).toHaveLength(7);
        for (const action of actions) {
            expect(action).toBeDisabled();
            await user.click(action);
        }
        expect(mockResetBranch).not.toHaveBeenCalled();
        expect(mockSelectSession).not.toHaveBeenCalled();
        expect(mockDeleteSession).not.toHaveBeenCalled();
        expect(menu).not.toBeDisabled();
        await user.click(menu);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("announces discovery loading with the shared spinner and a hidden label", () => {
        mockDiscovery = "loading";
        render(<AgentMobileShell />);
        expect(screen.getByRole("status")).toHaveTextContent("대화를 준비하고 있습니다.");
        expect(screen.getByText("대화를 준비하고 있습니다.")).toHaveClass("sr-only");
        expect(screen.queryByText("무엇을 도와드릴까요?")).not.toBeInTheDocument();
        expect(screen.getByRole("textbox", { name: "질문 입력" })).toBeDisabled();
    });

    it("greets an empty conversation once discovery is ready and hides the greeting when a message appears", () => {
        mockDiscovery = "loading";
        const { container, rerender } = render(<AgentMobileShell />);
        expect(screen.queryByText("무엇을 도와드릴까요?")).not.toBeInTheDocument();

        mockDiscovery = "enabled";
        rerender(<AgentMobileShell />);
        const thread = container.querySelector('[data-component="mobile_chat_agent-shell_thread"]');
        const greeting = thread?.firstElementChild?.firstElementChild;
        expect(greeting).toHaveAttribute("data-component", "mobile_chat_agent-shell_thread_greeting");
        expect(greeting).toHaveTextContent("무엇을 도와드릴까요?");
        expect(greeting).toHaveTextContent("고객·제공인력·일정·계약을 확인하고 권한이 있는 작업을 제안합니다.");

        mockMessages.push({ id: "user-message", role: "user", parts: [{ type: "text", text: "일정을 확인해 주세요." }] });
        rerender(<AgentMobileShell />);
        expect(screen.getByText("일정을 확인해 주세요.")).toBeInTheDocument();
        expect(screen.queryByText("무엇을 도와드릴까요?")).not.toBeInTheDocument();
    });

    it("hides the greeting when an open task has no conversation messages", () => {
        mockTask = {
            schemaVersion: 1,
            taskId: "11111111-1111-4111-8111-111111111111",
            sessionId: "22222222-2222-4222-8222-222222222222",
            kind: "clients.create",
            capabilityId: "clients.create",
            revision: 1,
            state: "collecting",
            confirmed: {},
            tentative: {},
            clearedFields: [],
            provenance: { confirmed: {}, tentative: {} },
            issues: [],
            constraints: { noSend: false },
            choiceSets: [],
            orderedChoiceRefs: [],
            target: null,
            consent: { choice: "unanswered", binding: null },
            action: null,
            times: { createdAt: mockDate(0), updatedAt: mockDate(0) },
            currentSnapshotRef: "33333333-3333-4333-8333-333333333333",
        };
        render(<AgentMobileShell />);

        expect(screen.queryByText("무엇을 도와드릴까요?")).not.toBeInTheDocument();
    });

    it("hides the greeting when a conversation error is shown", () => {
        mockErrorState = { code: "request_failed", message: "대화를 불러오지 못했습니다.", effectState: "nothing-happened" };
        render(<AgentMobileShell />);

        expect(screen.getByRole("alert")).toHaveTextContent("대화를 불러오지 못했습니다.");
        expect(screen.queryByText("무엇을 도와드릴까요?")).not.toBeInTheDocument();
    });

    it("hides the greeting while a stored conversation is being restored", () => {
        mockSessionRestoring = true;
        render(<AgentMobileShell />);

        expect(screen.queryByText("무엇을 도와드릴까요?")).not.toBeInTheDocument();
    });

    it("hides assistant bubbles containing only invisible parts", () => {
        mockMessages.push({ id: "empty", role: "assistant", parts: [{ type: "step-start" }, { type: "reasoning" }, { type: "text", text: "  " }] } as never);
        const { container } = render(<AgentMobileShell />);
        expect(container.querySelector("article")).not.toBeInTheDocument();
        expect(screen.getByText("무엇을 도와드릴까요?")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "좋아요" })).not.toBeInTheDocument();
    });

    it.each(["succeeded", "rejected"] as const)("shows the refreshed %s card read-only above its result", (status) => {
        mockMessages.push({ id: "agent-action-result:action-card", role: "assistant", parts: [
            { type: "data-action-proposal", data: { actionId: "action-card", capability: "service-records.edit", title: "제공기록지 정정", summary: "회차 변경 제안", expiresAt: "2026-01-01T00:00:00.000Z", expectedRevision: "revision-a", changes: { endDate: "2026-10-14" } } },
            { type: "data-action-result", data: { actionId: "action-card", status, summary: "작업 처리 결과" } },
        ] } as never);
        const { container } = render(<AgentMobileShell />);
        const card = screen.getByLabelText("처리된 작업 제안");
        expect(card).toHaveTextContent("회차 변경 제안");
        expect(card.compareDocumentPosition(screen.getByText("작업 처리 결과")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.queryByRole("button", { name: "승인하고 실행" })).not.toBeInTheDocument();
        expect(screen.queryByText("제공기록지 정정은 PC 관리자 화면에서 승인해 주세요.")).not.toBeInTheDocument();
        expect(container.querySelectorAll("article")).toHaveLength(1);
    });

    it("moves focus into the modal drawer, inerts the app, and restores focus on Escape", async () => {
        const user = userEvent.setup();
        render(<AgentMobileShell />);
        const menu = screen.getByRole("button", { name: "대화 목록" });

        await user.click(menu);

        const dialog = screen.getByRole("dialog", { name: "대화 목록" });
        expect(dialog).toHaveFocus();
        expect(document.querySelector('[data-slot="application-content"]')).toHaveProperty("inert", true);
        expect(menu).not.toBeDisabled();

        await user.keyboard("{Escape}");

        await waitFor(() => expect(screen.queryByRole("dialog", { name: "대화 목록" })).not.toBeInTheDocument());
        expect(menu).toHaveFocus();
        expect(document.querySelector('[data-slot="application-content"]')).toHaveProperty("inert", false);
    });

    it("does not submit the composer while Korean IME is composing", () => {
        render(<AgentMobileShell />);
        const composer = screen.getByRole("textbox", { name: "질문 입력" });

        fireEvent.change(composer, { target: { value: "한글" } });
        fireEvent.keyDown(composer, { key: "Enter", isComposing: true });
        expect(mockSendMessage).not.toHaveBeenCalled();

        fireEvent.keyDown(composer, { key: "Enter", isComposing: false });
        expect(mockSendMessage).toHaveBeenCalledWith("한글");
    });

    it("passes the full message ancestry to action approval parts", () => {
        mockMessages.push({
            id: "assistant-approval",
            role: "assistant",
            parts: [{
                type: "data-action-proposal",
                data: {
                    actionId: "action-1",
                    capability: "messages.send",
                    title: "메시지 발송",
                    summary: "발송 전에 확인해 주세요.",
                    expiresAt: "2099-08-03T00:00:00.000Z",
                    expectedRevision: "revision-1",
                    changes: { body: "안내" },
                },
            }],
        });

        render(<AgentMobileShell />);

        expect(screen.getByLabelText("승인 대기 작업")).toHaveAttribute(
            "data-component",
            "mobile_chat_agent-shell_thread_message-assistant_part-0_action-approval",
        );
    });

    it("shows no fallback warning for a normal reply carrying step-start markers around tool output", () => {
        mockMessages.push({
            id: "assistant-step-flow",
            role: "assistant",
            parts: [
                { type: "step-start" },
                { type: "text", text: "안내 문구입니다." },
                { type: "tool-lookup", state: "output-available", output: { ok: true } },
                { type: "step-start" },
                { type: "text", text: "마무리 문구입니다." },
            ],
        });

        render(<AgentMobileShell />);

        expect(screen.queryByText(/새 형식/)).not.toBeInTheDocument();
        expect(screen.getByText("안내 문구입니다.")).toBeInTheDocument();
        expect(screen.getByText("마무리 문구입니다.")).toBeInTheDocument();
    });

    it("offers a refresh action when another screen changed the task draft", () => {
        mockTaskNeedsReconciliation = true;

        render(<AgentMobileShell />);

        expect(screen.getAllByRole("alert")).toHaveLength(1);
        expect(screen.getByRole("alert")).toHaveTextContent("최신 초안을 확인한 뒤 다시 수정해 주세요.");
        expect(screen.queryByText("무엇을 도와드릴까요?")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "최신 초안 불러오기" }));
        expect(mockRefreshTask).toHaveBeenCalledTimes(1);
    });
});
