import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import type { MessageHistoryDetailPanel } from "@/components/app/messages/MessageHistoryDetailPanel";

import { ClientDetailPanel } from "../ClientDetailPanel";
import type { Client } from "@/lib/client/types";
import type {
    ClientUpcomingMessageTriggerJob,
    MessageLogRecord,
} from "@/features/message-triggers/types";
import { eformsignApi } from "@/services/api";

const mockUseClientMessageHistory = jest.fn();
const mockRetryHistory = jest.fn();
const mockResendJob = jest.fn();
const mockToast = jest.fn();
let mockMessageBranchRole = "manager";
let mockMessageRole = "user";
let mockDetailRetry: (() => void) | undefined;
jest.mock("@/hooks/useGetAuthUser", () => ({
    useGetAuthUser: () => ({ data: { role: mockMessageRole, branchRole: mockMessageBranchRole } }),
}));
const mockUseClientUpcomingMessageTriggerJobs = jest.fn();
const mockUseClientServiceRecords = jest.fn();
const mockUseClientServiceRecordRevisionHistory = jest.fn();
const mockServiceRecordsTabProps: Array<Record<string, unknown>> = [];

jest.mock("@/providers/LocaleProvider", () => ({
    useLocale: () => "ko",
}));

jest.mock("@/features/clients/hooks/use-clients", () => ({
    useClient: () => ({}),
    useConfirmBooking: () => ({ isPending: false, mutateAsync: jest.fn() }),
}));

jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
    useRetryMessageHistory: () => ({ mutateAsync: mockRetryHistory, isPending: false }),
    useResendMessageTriggerJob: () => ({ mutateAsync: mockResendJob, isPending: false }),
    useClientMessageHistory: (...args: unknown[]) => mockUseClientMessageHistory(...args),
    useClientUpcomingMessageTriggerJobs: (...args: unknown[]) => mockUseClientUpcomingMessageTriggerJobs(...args),
}));

jest.mock("@/features/service-records/hooks/use-service-records", () => ({
    useClientServiceRecords: () => mockUseClientServiceRecords(),
    useClientServiceRecordRevisionHistory: () => mockUseClientServiceRecordRevisionHistory(),
    useRetryServiceRecordDocument: () => ({
        isPending: false,
        variables: undefined,
        mutateAsync: jest.fn(),
    }),
}));

jest.mock("@/hooks/use-toast", () => ({
    useToast: () => ({ toast: mockToast }),
}));

jest.mock("@/services/api", () => ({
    eformsignApi: {
        getDocumentsByClientId: jest.fn().mockResolvedValue([]),
        getLinkConfirmations: jest.fn().mockResolvedValue([]),
    },
}));

jest.mock("@/components/app/messages/MessageHistoryDetailPanel", () => ({
    ...jest.requireActual("@/components/app/messages/MessageHistoryDetailPanel"),
    getMessageHistoryTimestamp: (record: MessageLogRecord) => record.lastAttemptAt ?? record.updatedAt,
    formatMessageHistoryDate: (value: string) => `날짜 ${value}`,
    MESSAGE_HISTORY_STATUS_META: {
        sent: { avatarClass: "status-avatar-sent", icon: jest.requireActual("@/components/app/messages/MessageHistoryDetailPanel").MESSAGE_HISTORY_STATUS_META.sent.icon },
        failed: { avatarClass: "status-avatar-failed" },
        pending: { avatarClass: "status-avatar-pending" },
        canceled: { avatarClass: "status-avatar-canceled" },
        needs_setup: { avatarClass: "status-avatar-needs-setup" },
    },
    normalizeMessageHistoryRecord: (record: MessageLogRecord, options: { recipientNameFallback?: string; recipientListLabelFallback?: string }) => ({
        id: record.id,
        title: record.ruleName ?? record.templateKey,
        templateLabel: record.templateKey,
        recipientName: record.recipientName ?? options.recipientNameFallback ?? "",
        recipientPhone: record.recipientPhone ?? "",
        recipientListLabel: record.clientName ?? options.recipientListLabelFallback ?? "",
        channelLabel: "메시지",
        sentAt: record.lastAttemptAt ?? record.updatedAt,
        status: record.status,
        isResent: jest.requireActual("@/components/app/messages/MessageHistoryDetailPanel").normalizeMessageHistoryRecord(record, options).isResent,
        isRetryBlocked: jest.requireActual("@/components/app/messages/MessageHistoryDetailPanel").normalizeMessageHistoryRecord(record, options).isRetryBlocked,
        isOutdatedDraft: jest.requireActual("@/components/app/messages/MessageHistoryDetailPanel").normalizeMessageHistoryRecord(record, options).isOutdatedDraft,
        messagePreview: record.messageBody,
        failureReason: record.status === "failed" ? record.errorMessage ?? undefined : undefined,
        cancelReason: record.status === "canceled" ? record.errorMessage ?? undefined : undefined,
        recipientType: record.recipientType,
        resendBlock: jest.requireActual("@/components/app/messages/MessageHistoryDetailPanel").normalizeMessageHistoryRecord(record, options).resendBlock,
        icon: jest.requireActual("@/components/app/messages/MessageHistoryDetailPanel").normalizeMessageHistoryRecord(record, options).icon,
    }),
    MessageHistoryDetailPanel: (props: ComponentProps<typeof MessageHistoryDetailPanel>) => {
        mockDetailRetry = props.onRetry;
        const ActualPanel = jest.requireActual("@/components/app/messages/MessageHistoryDetailPanel").MessageHistoryDetailPanel;
        return <div data-testid="message-history-detail-body"><ActualPanel {...props} /></div>;
    },
}));

jest.mock("@/components/app/clients/ClientServiceRecordsTab", () => ({
    ClientServiceRecordsTab: (props: Record<string, unknown>) => {
        mockServiceRecordsTabProps.push(props);
        return null;
    },
}));

jest.mock("@/components/app/v3", () => ({
    AnimatedSlotList: ({
        items,
        isLoading,
        itemDataComponent,
        render,
        onSlotClick,
    }: {
        items?: readonly unknown[] | null;
        isLoading: boolean;
        itemDataComponent?: string;
        render: (args: { item: unknown | null; index: number; isLoading: boolean }) => ReactNode;
        onSlotClick?: (item: unknown, index: number) => void;
    }) => (
        <div data-component={itemDataComponent}>
            {isLoading ? null : (items ?? []).map((item, index) => (
                <div
                    key={String((item as { id?: string | number }).id ?? index)}
                    data-component={itemDataComponent}
                    role={onSlotClick ? "button" : undefined}
                    tabIndex={onSlotClick ? 0 : undefined}
                    onClick={() => onSlotClick?.(item, index)}
                >
                    {render({ item, index, isLoading: false })}
                </div>
            ))}
        </div>
    ),
    AnimatedSlotListItemContent: ({
        title,
        subtitle,
        meta,
        status,
        iconContainerClassName,
        icon: Icon,
        "data-component": dataComponent,
    }: {
        title: ReactNode;
        subtitle?: ReactNode;
        meta?: ReactNode;
        status?: ReactNode;
        iconContainerClassName?: string;
        icon: import("lucide-react").LucideIcon;
        "data-component"?: string;
    }) => (
        <article data-component={dataComponent}>
            <div data-slot="icon" className={iconContainerClassName}><Icon /></div>
            <h4>{title}</h4>
            {subtitle ? <div data-slot="subtitle">{subtitle}</div> : null}
            {meta ? <div data-slot="meta">{meta}</div> : null}
            {status ? <div data-slot="status">{status}</div> : null}
        </article>
    ),
    DetailEmptyState: ({ message }: { message: string }) => <p>{message}</p>,
    DetailPanel: ({ children, tabs, trailing, badges }: { children: ReactNode; tabs?: ReactNode; trailing?: ReactNode; badges?: ReactNode }) => <main>{tabs}{badges}{trailing}{children}</main>,
    DetailTabPanels: ({ activeTab, panels }: { activeTab: string; panels: Array<{ key: string; children: ReactNode }> }) => (
        <>{panels.find((panel) => panel.key === activeTab)?.children}</>
    ),
    DetailTabs: ({
        tabs,
        onTabChange,
    }: {
        tabs: Array<{ key: string; label: ReactNode }>;
        onTabChange: (key: string) => void;
    }) => (
        <nav>
            {tabs.map((tab) => (
                <button key={tab.key} type="button" onClick={() => onTabChange(tab.key)}>
                    {tab.label}
                </button>
            ))}
        </nav>
    ),
    InfoCard: ({ children }: { children: ReactNode }) => <section data-source-component="InfoCard">{children}</section>,
    InfoRow: ({ label, value }: { label: string; value: ReactNode }) => <div><span>{label}</span><span>{value}</span></div>,
    StatusBadge: () => null,
}));

const client: Client = {
    id: 1,
    name: "김고객",
    birthday: null,
    dueDate: null,
    birthDate: null,
    address: null,
    phone: "01011112222",
    primaryEmployee: null,
    secondaryEmployee: null,
    type: null,
    duration: null,
    fullPrice: null,
    grant: null,
    actualPrice: null,
    startDate: null,
    endDate: null,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: null,
    bookingConfirmedAt: null,
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
};

const historyRecord: MessageLogRecord = {
    id: 10,
    provider: "sms",
    templateKey: "SURVEY",
    triggerJobId: "job-10",
    receiver: "01011112222",
    clientId: client.id,
    recipientPhone: "01011112222",
    messageBody: "본문은 선택한 상세 화면에서만 보여야 하는 긴 메시지 본문입니다.",
    variables: {},
    status: "sent",
    aligoMid: null,
    errorMessage: null,
    attempts: 1,
    lastAttemptAt: "2026-09-28T06:00:00.000Z",
    nextRetryAt: null,
    createdAt: "2026-09-28T05:59:00.000Z",
    updatedAt: "2026-09-28T06:00:00.000Z",
    ruleId: "rule-10",
    ruleName: "모니터링 설문",
    eventType: "SERVICE_END",
    offsetType: "IMMEDIATE",
    offsetDays: 0,
    scheduledFor: null,
    recipientType: "CLIENT",
    recipientName: "김고객",
    clientName: "김고객",
    employeeName: null,
};

const failedHistoryRecord: MessageLogRecord = {
    ...historyRecord,
    id: 11,
    ruleName: "실패 안내",
    status: "failed",
    errorMessage: "수신자 번호 오류",
};

const canceledHistoryRecord: MessageLogRecord = {
    ...historyRecord,
    id: 12,
    ruleName: "취소 안내",
    status: "canceled",
    errorMessage: "운영 취소",
};

const upcomingJob: ClientUpcomingMessageTriggerJob = {
    id: "upcoming-1",
    ruleName: "서비스 종료 안내",
    templateKey: "SERVICE_END_NOTICE",
    scheduledFor: "2026-09-29T06:00:00.000Z",
    nextAttemptAt: null,
    effectiveDueAt: "2026-09-29T06:00:00.000Z",
    status: "pending",
    recipientType: "CLIENT",
    recipientName: "김고객",
};

function historyQuery(
    items: MessageLogRecord[],
    overrides: Partial<{
        isError: boolean;
        isLoading: boolean;
        isPaused: boolean;
        data: unknown;
        hasNextPage: boolean;
        isFetchingNextPage: boolean;
        isFetchNextPageError: boolean;
        isRefetching: boolean;
        fetchNextPage: jest.Mock;
        refetch: jest.Mock;
    }> = {},
) {
    return {
        items,
        data: { pages: [] } as unknown,
        isError: false,
        isLoading: false,
        isPaused: false,
        isFetchingNextPage: false,
        isFetchNextPageError: false,
        isRefetching: false,
        hasNextPage: false,
        fetchNextPage: jest.fn(),
        refetch: jest.fn(),
        ...overrides,
    };
}

function upcomingQuery(
    items: ClientUpcomingMessageTriggerJob[],
    overrides: Partial<{
        isError: boolean;
        isLoading: boolean;
        isPaused: boolean;
        data: unknown;
        isFetchingNextPage: boolean;
        isFetchNextPageError: boolean;
        isRefetching: boolean;
        hasNextPage: boolean;
        fetchNextPage: jest.Mock;
        refetch: jest.Mock;
    }> = {},
) {
    return {
        items,
        data: { pages: [] } as unknown,
        isError: false,
        isLoading: false,
        isPaused: false,
        isFetchingNextPage: false,
        isFetchNextPageError: false,
        isRefetching: false,
        hasNextPage: false,
        fetchNextPage: jest.fn(),
        refetch: jest.fn(),
        ...overrides,
    };
}

function renderPanel(layout: "desktop" | "mobile" = "desktop") {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={queryClient}>
            <ClientDetailPanel client={client} trailing={null} layout={layout} />
        </QueryClientProvider>,
    );
}

describe("ClientDetailPanel messages tab", () => {
    const resizeObserverDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    beforeAll(() => {
        Object.defineProperty(globalThis, "ResizeObserver", {
            configurable: true,
            value: jest.fn(() => ({ observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn() })),
        });
    });
    afterAll(() => {
        if (resizeObserverDescriptor) {
            Object.defineProperty(globalThis, "ResizeObserver", resizeObserverDescriptor);
        } else {
            Reflect.deleteProperty(globalThis, "ResizeObserver");
        }
    });

    beforeEach(() => {
        jest.clearAllMocks();
        mockMessageBranchRole = "manager";
        mockMessageRole = "user";
        mockDetailRetry = undefined;
        mockRetryHistory.mockResolvedValue({ status: "sent" });
        mockResendJob.mockResolvedValue({ status: "sent" });
        (eformsignApi.getDocumentsByClientId as jest.Mock).mockResolvedValue([]);
        mockServiceRecordsTabProps.length = 0;
        mockUseClientServiceRecords.mockReturnValue({ data: undefined, isError: false, isLoading: false, isPaused: false });
        mockUseClientServiceRecordRevisionHistory.mockReturnValue({
            data: undefined,
            error: undefined,
            isError: false,
            isLoading: false,
            isPaused: false,
            isFetching: false,
            refetch: jest.fn(),
        });
        mockUseClientMessageHistory.mockReturnValue(historyQuery([historyRecord]));
        mockUseClientUpcomingMessageTriggerJobs.mockReturnValue({
            items: [upcomingJob],
            isError: false,
            isLoading: false,
            isFetchingNextPage: false,
            hasNextPage: false,
            fetchNextPage: jest.fn(),
            refetch: jest.fn(),
        });
    });

    function openMessagesTab(layout: "desktop" | "mobile" = "desktop") {
        renderPanel(layout);
        fireEvent.click(screen.getByRole("button", { name: "알림 발송" }));
    }

    it("renders upcoming and history as direct list zones without InfoCard wrappers", () => {
        openMessagesTab();

        expect(screen.getByText("예정된 자동 메시지")).toBeInTheDocument();
        expect(screen.getByText("발송 기록")).toBeInTheDocument();
        expect(screen.getAllByText("서비스 종료 안내").length).toBeGreaterThan(0);
        expect(screen.getAllByText("고객: 김고객").length).toBeGreaterThan(0);
        expect(screen.getByText("모니터링 설문")).toBeInTheDocument();
        expect(screen.getByText("발송 성공")).toBeInTheDocument();
        expect(screen.getByText("날짜 2026-09-28T06:00:00.000Z")).toBeInTheDocument();

        const zones = document.querySelectorAll('[data-slot="message-zone"]');
        expect(zones).toHaveLength(2);
        zones.forEach((zone) => {
            expect(zone.getAttribute("data-source-component")).not.toBe("InfoCard");
            expect(zone.querySelector('[data-source-component="InfoCard"]')).toBeNull();
        });
    });

    function openRecord(record: MessageLogRecord) {
        mockUseClientMessageHistory.mockReturnValue(historyQuery([record]));
        openMessagesTab();
        fireEvent.click(screen.getByRole("heading", { name: record.ruleName! }).closest('[role="button"]')!);
    }

    it.each([
        { resentByLogId: 12, retryBlockedByLogId: null, success: true },
        { resentByLogId: null, retryBlockedByLogId: 12, success: false },
        { resentByLogId: null, retryBlockedByLogId: null, success: false },
    ])("uses success avatars only for resent logs (%j)", ({ resentByLogId, retryBlockedByLogId, success }) => {
        mockUseClientMessageHistory.mockReturnValue(historyQuery([{ ...failedHistoryRecord, resentByLogId, retryBlockedByLogId }]));
        openMessagesTab();
        const row = screen.getByRole("heading", { name: "실패 안내" }).closest('[role="button"]');
        const avatar = row?.querySelector('[data-slot="icon"]');
        expect(avatar).toHaveClass(success ? "status-avatar-sent" : "status-avatar-failed");
        expect(avatar?.querySelector(success ? ".lucide-circle-check" : ".lucide-calendar-range")).toBeInTheDocument();
        expect(avatar?.querySelector(success ? ".lucide-calendar-range" : ".lucide-circle-check")).toBeNull();
    });

    it("retries a failed client log using its log id, not its trigger job id", async () => {
        openRecord({ ...failedHistoryRecord, resentByLogId: null, retryBlockedByLogId: null });
        expect(screen.getByRole("button", { name: "재발송" })).toBeEnabled();
        fireEvent.click(screen.getByRole("button", { name: "재발송" }));
        await waitFor(() => expect(mockRetryHistory).toHaveBeenCalledWith(11));
        expect(mockResendJob).not.toHaveBeenCalled();
        await waitFor(() => expect(mockToast).toHaveBeenCalledWith({ variant: "success", description: "재발송 요청을 접수했어요" }));
    });

    it.each([
        { draft: "an outdated draft", variables: { supersededTriggerJobId: "job-10" }, retryButtons: 0 },
        { draft: "a current draft", variables: {} as Record<string, string>, retryButtons: 1 },
    ])("shows $retryButtons retry button(s) for the failed log of $draft", ({ variables, retryButtons }) => {
        openRecord({ ...failedHistoryRecord, variables });
        expect(screen.getByTestId("message-history-detail-body")).toHaveTextContent(failedHistoryRecord.messageBody);
        expect(screen.queryAllByRole("button", { name: "재발송" })).toHaveLength(retryButtons);
    });

    it("keeps failed badges and blocks the button and callback for a blocked but not resent log", () => {
        openRecord({ ...failedHistoryRecord, resentByLogId: null, retryBlockedByLogId: 12 });
        expect(screen.queryByText("재발송됨")).not.toBeInTheDocument();
        expect(screen.getAllByText("발송 실패")).toHaveLength(2);
        screen.getAllByText("발송 실패").forEach(badge => expect(badge).not.toHaveClass("bg-status-success"));
        const retry = screen.getByRole("button", { name: "재발송" });
        expect(retry).toBeDisabled();
        fireEvent.click(retry);
        mockDetailRetry?.();
        expect(mockRetryHistory).not.toHaveBeenCalled();
        expect(mockResendJob).not.toHaveBeenCalled();
    });

    it("replaces failed badges with 재발송됨 and blocks both the button and retry callback", () => {
        openRecord({ ...failedHistoryRecord, resentByLogId: 12 });
        expect(screen.getAllByText("재발송됨")).toHaveLength(2);
        screen.getAllByText("재발송됨").forEach(badge => expect(badge).toHaveClass("bg-status-success"));
        expect(screen.queryByText("발송 실패")).not.toBeInTheDocument();
        const retry = screen.getByRole("button", { name: "재발송" });
        expect(retry).toBeDisabled();
        fireEvent.click(retry);
        mockDetailRetry?.();
        expect(mockRetryHistory).not.toHaveBeenCalled();
        expect(mockResendJob).not.toHaveBeenCalled();
    });

    it("resends a needs_setup job with its trigger job id", async () => {
        openRecord({ ...historyRecord, id: "job-row", provider: "message_job", status: "needs_setup", triggerJobId: "job-setup" });
        fireEvent.click(screen.getByRole("button", { name: "재발송" }));
        await waitFor(() => expect(mockResendJob).toHaveBeenCalledWith("job-setup"));
        expect(mockRetryHistory).not.toHaveBeenCalled();
    });

    it("disables a branch-blocked job, explains the safeguard, and guards the callback", async () => {
        openRecord({ ...historyRecord, id: "job-row", provider: "message_job", status: "needs_setup", resendBlockedBy: "branch" });
        const retry = screen.getByRole("button", { name: "재발송" });
        expect(retry).toBeDisabled();
        fireEvent.click(retry);
        fireEvent.focus(retry.closest('[data-slot="hover-card-trigger"]')!);
        expect(await screen.findByText("지점 자동 전송이 꺼져 있어요")).toBeInTheDocument();
        expect(screen.getByText("이 지점의 ‘자동 전송 실행’이 꺼져 있어 재발송할 수 없어요.")).toBeInTheDocument();
        expect(mockDetailRetry).toEqual(expect.any(Function));
        mockDetailRetry?.();
        expect(mockRetryHistory).not.toHaveBeenCalled();
        expect(mockResendJob).not.toHaveBeenCalled();
    });

    it.each(["owner", "user"])("only links account safeguards for an owner (%s)", async role => {
        mockMessageRole = role;
        openRecord({ ...historyRecord, id: "job-row", provider: "message_job", status: "needs_setup", resendBlockedBy: "recipient", resendBlockedRecipient: { kind: "user", id: "9" } });
        const retry = screen.getByRole("button", { name: "재발송" });
        expect(retry).toBeDisabled();
        fireEvent.focus(retry.closest('[data-slot="hover-card-trigger"]')!);
        await screen.findByText("자동 문자가 꺼져 있어요");
        if (role === "owner") {
            expect(screen.getByRole("link")).toHaveAttribute("href", expect.stringContaining("accounts"));
        } else {
            expect(screen.queryByRole("link")).not.toBeInTheDocument();
        }
    });

    it.each(["sent", "pending", "canceled", "needs_setup"] as const)("does not retry an ineligible %s log", status => {
        openRecord({ ...historyRecord, status });
        expect(screen.queryByRole("button", { name: "재발송" })).not.toBeInTheDocument();
    });

    it("does not offer retry without branch management permission", () => {
        mockMessageBranchRole = "staff";
        openRecord(failedHistoryRecord);
        expect(screen.queryByRole("button", { name: "재발송" })).not.toBeInTheDocument();
    });

    it("keeps the body out of list rows while preserving the selected detail view", () => {
        openMessagesTab();

        expect(screen.queryByText(historyRecord.messageBody)).not.toBeInTheDocument();
        const historyRow = screen.getByRole("heading", { name: "모니터링 설문" }).closest('[role="button"]');
        expect(historyRow).toBeInTheDocument();
        fireEvent.click(historyRow!);
        expect(screen.getByTestId("message-history-detail-body")).toHaveTextContent(historyRecord.messageBody);
    });

    it("shows inline failure and cancellation reasons with status-specific icon colors", () => {
        mockUseClientMessageHistory.mockReturnValue(historyQuery([failedHistoryRecord, canceledHistoryRecord]));
        openMessagesTab();

        expect(screen.getByText("사유: 수신자 번호 오류")).toBeInTheDocument();
        expect(screen.getByText("사유: 운영 취소")).toBeInTheDocument();

        const failedRow = screen.getByRole("heading", { name: "실패 안내" }).closest('[role="button"]');
        const canceledRow = screen.getByRole("heading", { name: "취소 안내" }).closest('[role="button"]');
        expect(failedRow?.querySelector('[data-slot="icon"]')).toHaveClass("status-avatar-failed");
        expect(canceledRow?.querySelector('[data-slot="icon"]')).toHaveClass("status-avatar-canceled");
    });

    it("reads this client's history by client id, and only while the messages tab is open", () => {
        renderPanel();
        expect(mockUseClientMessageHistory).toHaveBeenLastCalledWith(
            client.id,
            expect.objectContaining({ enabled: false, limit: 50 }),
        );

        fireEvent.click(screen.getByRole("button", { name: "알림 발송" }));
        expect(mockUseClientMessageHistory).toHaveBeenLastCalledWith(
            client.id,
            expect.objectContaining({ enabled: true, limit: 50 }),
        );
    });

    it("shows a record far older than any branch-wide window, since the server scopes it to the client", () => {
        const ancientRecord: MessageLogRecord = {
            ...historyRecord,
            id: 1,
            ruleName: "오래된 안내",
            createdAt: "2024-01-02T00:00:00.000Z",
            updatedAt: "2024-01-02T00:00:00.000Z",
            lastAttemptAt: "2024-01-02T00:00:00.000Z",
        };
        mockUseClientMessageHistory.mockReturnValue(historyQuery([ancientRecord]));

        openMessagesTab();

        expect(screen.getByText("오래된 안내")).toBeInTheDocument();
        expect(screen.queryByText("메시지 발송 내역이 없습니다")).not.toBeInTheDocument();
    });

    it("says only recent records are shown when the server holds older ones, and loads them on request", () => {
        const fetchNextPage = jest.fn();
        mockUseClientMessageHistory.mockReturnValue(historyQuery([historyRecord], { hasNextPage: true, fetchNextPage }));

        openMessagesTab();

        expect(screen.getByText("최근 발송 기록만 표시하고 있어요")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "이전 발송 기록 더 불러오기" }));
        expect(fetchNextPage).toHaveBeenCalledTimes(1);
    });

    it("never reports an empty history while older pages are still on the server", () => {
        mockUseClientMessageHistory.mockReturnValue(historyQuery([], { hasNextPage: true }));

        openMessagesTab();

        expect(screen.queryByText("메시지 발송 내역이 없습니다")).not.toBeInTheDocument();
        expect(screen.getByText("최근 발송 기록만 표시하고 있어요")).toBeInTheDocument();
    });

    it("reports an empty history only when the server has nothing more", () => {
        mockUseClientMessageHistory.mockReturnValue(historyQuery([]));

        openMessagesTab();

        expect(screen.getByText("메시지 발송 내역이 없습니다")).toBeInTheDocument();
        expect(screen.queryByText("최근 발송 기록만 표시하고 있어요")).not.toBeInTheDocument();
    });

    it("constrains the messages track for both desktop and mobile presentations", () => {
        openMessagesTab("desktop");
        const desktopSections = document.querySelector('[data-component$="_content_messages_sections"]');
        expect(desktopSections).toBeInTheDocument();
        expect(desktopSections).toHaveClass("min-w-0", "w-full", "max-w-full");

        const desktopTrack = document.querySelector('[data-component$="-message-slide-track"]');
        expect(desktopTrack).toHaveClass("min-w-0", "w-full", "max-w-full");

        cleanup();
        openMessagesTab("mobile");
        const mobilePresentation = document.querySelector('[data-slot="client-detail-presentation"]');
        expect(mobilePresentation).toHaveClass("min-w-0", "w-full", "max-w-full");
    });

    describe("failed loads", () => {
        const historyZone = () => document.querySelectorAll<HTMLElement>('[data-slot="message-zone"]')[1];
        const upcomingZone = () => document.querySelectorAll<HTMLElement>('[data-slot="message-zone"]')[0];

        it("shows the failed-load state with a retry, not the empty text, when the history failed and nothing is loaded", () => {
            const refetch = jest.fn();
            mockUseClientMessageHistory.mockReturnValue(historyQuery([], { isError: true, refetch }));
            openMessagesTab();

            const alert = within(historyZone()).getByRole("alert");
            expect(alert).toHaveTextContent("메시지 발송 내역을 불러오지 못했습니다");
            expect(within(historyZone()).queryByText("메시지 발송 내역이 없습니다")).not.toBeInTheDocument();

            fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
            expect(refetch).toHaveBeenCalledTimes(1);
        });

        it("keeps the loaded history and adds a notice whose retry refetches when a refresh failed", () => {
            const refetch = jest.fn();
            const fetchNextPage = jest.fn();
            mockUseClientMessageHistory.mockReturnValue(
                historyQuery([historyRecord], { isError: true, refetch, fetchNextPage }),
            );
            openMessagesTab();

            expect(within(historyZone()).getByText("모니터링 설문")).toBeInTheDocument();
            const alert = within(historyZone()).getByRole("alert");
            expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");

            fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
            expect(refetch).toHaveBeenCalledTimes(1);
            expect(fetchNextPage).not.toHaveBeenCalled();
        });

        it("retries the older page when that is what failed", () => {
            const refetch = jest.fn();
            const fetchNextPage = jest.fn();
            mockUseClientMessageHistory.mockReturnValue(historyQuery([historyRecord], {
                isError: true,
                isFetchNextPageError: true,
                hasNextPage: true,
                refetch,
                fetchNextPage,
            }));
            openMessagesTab();

            expect(within(historyZone()).getByText("모니터링 설문")).toBeInTheDocument();
            fireEvent.click(within(within(historyZone()).getByRole("alert")).getByRole("button", { name: "다시 시도" }));
            expect(fetchNextPage).toHaveBeenCalledTimes(1);
            expect(refetch).not.toHaveBeenCalled();
        });

        it("shows no alert for a healthy history, and the empty text only after a successful empty load", () => {
            mockUseClientMessageHistory.mockReturnValue(historyQuery([]));
            openMessagesTab();

            expect(within(historyZone()).getByText("메시지 발송 내역이 없습니다")).toBeInTheDocument();
            expect(within(historyZone()).queryByRole("alert")).not.toBeInTheDocument();
        });

        it("keeps the cached upcoming jobs and adds a notice whose retry refetches when a refresh failed", () => {
            const refetch = jest.fn();
            mockUseClientUpcomingMessageTriggerJobs.mockReturnValue(
                upcomingQuery([upcomingJob], { isError: true, refetch }),
            );
            openMessagesTab();

            expect(within(upcomingZone()).getByRole("heading", { name: "서비스 종료 안내" })).toBeInTheDocument();
            const alert = within(upcomingZone()).getByRole("alert");
            expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
            expect(within(upcomingZone()).queryByText("예정된 자동 메시지를 불러오지 못했어요")).not.toBeInTheDocument();

            fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
            expect(refetch).toHaveBeenCalledTimes(1);
        });

        it("keeps the screen's own failure UI and its retry for upcoming jobs when nothing is loaded", () => {
            const refetch = jest.fn();
            mockUseClientUpcomingMessageTriggerJobs.mockReturnValue(upcomingQuery([], { isError: true, refetch }));
            openMessagesTab();

            expect(within(upcomingZone()).getByText("예정된 자동 메시지를 불러오지 못했어요")).toBeInTheDocument();
            expect(within(upcomingZone()).queryByRole("alert")).not.toBeInTheDocument();
            expect(within(upcomingZone()).queryByText("예정된 자동 메시지가 없습니다")).not.toBeInTheDocument();

            fireEvent.click(within(upcomingZone()).getByRole("button", { name: "다시 시도" }));
            expect(refetch).toHaveBeenCalledTimes(1);
        });

        describe("paused (offline) loads are loading, never empty", () => {
            it("shows the history skeleton, not the empty text, while the first read is paused with no data", () => {
                mockUseClientMessageHistory.mockReturnValue(historyQuery([], { isPaused: true, data: undefined }));
                openMessagesTab();

                expect(within(historyZone()).getByRole("status", { name: "메시지 발송 내역을 불러오는 중" })).toBeInTheDocument();
                expect(within(historyZone()).queryByText("메시지 발송 내역이 없습니다")).not.toBeInTheDocument();
                expect(within(historyZone()).queryByRole("alert")).not.toBeInTheDocument();
            });

            it("shows the upcoming loading state, not the empty text, while the first read is paused with no data", () => {
                mockUseClientUpcomingMessageTriggerJobs.mockReturnValue(
                    upcomingQuery([], { isPaused: true, data: undefined }),
                );
                openMessagesTab();

                // The loading state is the list's own skeleton slots inside the list wrapper.
                expect(upcomingZone().querySelector('[data-slot="upcoming-messages"]')).not.toBeNull();
                expect(within(upcomingZone()).queryByText("예정된 자동 메시지가 없습니다")).not.toBeInTheDocument();
                expect(within(upcomingZone()).queryByRole("alert")).not.toBeInTheDocument();
            });

            it("keeps the empty text when a paused refetch already has a successful empty load", () => {
                mockUseClientMessageHistory.mockReturnValue(historyQuery([], { isPaused: true }));
                mockUseClientUpcomingMessageTriggerJobs.mockReturnValue(upcomingQuery([], { isPaused: true }));
                openMessagesTab();

                expect(within(historyZone()).getByText("메시지 발송 내역이 없습니다")).toBeInTheDocument();
                expect(within(upcomingZone()).getByText("예정된 자동 메시지가 없습니다")).toBeInTheDocument();
            });

            it("hands the service-record tab a loading state for a paused overview and a paused revision history", () => {
                mockUseClientServiceRecords.mockReturnValue({ data: undefined, isError: false, isLoading: false, isPaused: true });
                mockUseClientServiceRecordRevisionHistory.mockReturnValue({
                    data: undefined,
                    error: undefined,
                    isError: false,
                    isLoading: false,
                    isPaused: true,
                    isFetching: false,
                    refetch: jest.fn(),
                });
                renderPanel("desktop");
                fireEvent.click(screen.getByRole("button", { name: "제공기록지" }));

                const props = mockServiceRecordsTabProps[mockServiceRecordsTabProps.length - 1];
                expect(props.isLoading).toBe(true);
                expect(props.isRevisionHistoryLoading).toBe(true);
                expect(props.isError).toBe(false);
                expect(props.isRevisionHistoryError).toBe(false);
            });

            it("does not call the service-record tab loading once the overview has data", () => {
                mockUseClientServiceRecords.mockReturnValue({
                    data: { record: null, assignments: [] },
                    isError: false,
                    isLoading: false,
                    isPaused: true,
                });
                renderPanel("desktop");
                fireEvent.click(screen.getByRole("button", { name: "제공기록지" }));

                const props = mockServiceRecordsTabProps[mockServiceRecordsTabProps.length - 1];
                expect(props.isLoading).toBe(false);
            });
        });

        describe("retry button reflects the in-flight retry", () => {
            const retryButton = (zone: HTMLElement, busy = false) =>
                within(within(zone).getByRole("alert")).getByRole("button", { name: busy ? "다시 시도 중" : "다시 시도" });

            const sections = [
                {
                    name: "message history",
                    zone: historyZone,
                    mockFor: (overrides: Parameters<typeof historyQuery>[1]) =>
                        mockUseClientMessageHistory.mockReturnValue(historyQuery([historyRecord], {
                            isError: true,
                            ...overrides,
                        })),
                },
                {
                    name: "upcoming jobs",
                    zone: upcomingZone,
                    mockFor: (overrides: Parameters<typeof upcomingQuery>[1]) =>
                        mockUseClientUpcomingMessageTriggerJobs.mockReturnValue(upcomingQuery([upcomingJob], {
                            isError: true,
                            ...overrides,
                        })),
                },
            ];

            it.each(sections)("$name: disables retry while a failed next page is being refetched", ({ zone, mockFor }) => {
                mockFor({ isFetchNextPageError: true, hasNextPage: true, isFetchingNextPage: true, isRefetching: false });
                openMessagesTab();

                expect(retryButton(zone(), true)).toBeDisabled();
            });

            it.each(sections)("$name: disables retry while the list is being refetched", ({ zone, mockFor }) => {
                mockFor({ isRefetching: true });
                openMessagesTab();

                expect(retryButton(zone(), true)).toBeDisabled();
            });

            it.each(sections)("$name: keeps retry enabled when nothing is in flight", ({ zone, mockFor }) => {
                mockFor({});
                openMessagesTab();

                expect(retryButton(zone())).toBeEnabled();
            });
        });
    });
});
