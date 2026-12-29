import fs from "node:fs";
import { randomUUID } from "node:crypto";

import { fireEvent, render as renderView, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createContext, useContext, type ReactElement, type ReactNode } from "react";
import { AxiosError, AxiosHeaders } from "axios";
import { MESSAGE_JOB_RESEND_COPY, createProblemDetails } from "@babyjamjam/shared";
import { messageDeliveryApi } from "@/services/api";

import MessagesPage from "./page";

function getContentField() {
  return screen.getByRole("textbox", { name: "템플릿 내용" });
}

function readContent() {
  const clone = getContentField().cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-variable-key]").forEach((node) => {
    node.replaceWith(document.createTextNode(`{{${node.getAttribute("data-variable-key")}}}`));
  });
  clone.querySelectorAll("br").forEach((node) => {
    node.replaceWith(document.createTextNode(node.classList.contains("ProseMirror-trailingBreak") ? "" : "\n"));
  });
  return clone.textContent;
}

function replaceContent(value: string) {
  const field = getContentField();
  act(() => {
    field.focus();
    fireEvent.keyDown(field, { key: "a", code: "KeyA", ctrlKey: true });
    fireEvent.paste(field, { clipboardData: { getData: () => value } });
  });
}

const source = fs.readFileSync(require.resolve("./page"), "utf8");
const navigationSource = fs.readFileSync(require.resolve("@/components/app/messages/useMessageSections"), "utf8");

function render(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderView(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  });
}

describe("MessagesPage template type labels", () => {
  it("keeps branch template semantics when the selected detail is unavailable", () => {
    expect(source).toContain("const isBranchTemplate = userTemplateId !== null");
    expect(source).toContain('isBranchTemplate ? "지점 템플릿" : "기본 템플릿"');
    expect(source).toContain("지점 템플릿 · 정보를 불러오지 못했습니다.");
    expect(source).not.toContain("관리자 페이지에서 수정");
  });
});

describe("MessagesPage trigger section gating", () => {
  it("uses the active branch-management role for trigger rules", () => {
    const unreleasedIds = navigationSource
      .split("const UNRELEASED_SECTION_IDS = new Set<MessageSectionId>([")[1]
      ?.split("]);")[0];

    expect(unreleasedIds).toBeDefined();
    // "scheduled" and "history" are folded into one section that's gated only by
    // sender approval (see SENDER_APPROVAL_EXEMPT_SECTION_IDS below). Templates
    // are editable by every authenticated branch user, while trigger rules stay
    // owner-only.
    expect(unreleasedIds).not.toContain('"scheduled"');
    expect(unreleasedIds).not.toContain('"history"');
    expect(unreleasedIds).toContain('"triggers"');
    expect(navigationSource).toContain("const canManageBranchMessages = canManageBranchFromAuthQuery(authUserQuery)");
    expect(navigationSource).toContain("UNRELEASED_SECTION_IDS.has(section.id) && !canManageBranchMessages");
    expect(navigationSource).not.toContain("ROLES.owner");
  });
});

describe("MessagesPage sender approval gating", () => {
  it("keeps send, settings, and template editing available while sender approval is pending", () => {
    expect(navigationSource).toContain(
      'const SENDER_APPROVAL_EXEMPT_SECTION_IDS = new Set<MessageSectionId>(["send", "settings", "templates"]);',
    );
    expect(navigationSource).toContain(
      "const isSenderApprovalRequired = senderApproval?.isApproved === false",
    );
    expect(navigationSource).toContain(
      "!SENDER_APPROVAL_EXEMPT_SECTION_IDS.has(section.id)",
    );
  });
});
import {
  useCancelUpcomingMessageTriggerJob,
  useMessageHistory,
  useResendMessageTriggerJob,
  useRetryMessageHistory,
  useUpcomingMessageTriggerJobs,
} from "@/features/message-triggers/hooks/use-message-triggers";
import type { MessageLogRecord, UpcomingMessageTriggerJob } from "@/features/message-triggers/types";

const mockToast = jest.fn();
const mockUseMessageTemplates = jest.fn();
let mockDocumentJobsActive = false;

jest.mock("@/features/document-jobs/DocumentJobsProvider", () => {
  const actual = jest.requireActual("@/features/document-jobs/DocumentJobsProvider");
  return {
    ...actual,
    useDocumentJobs: () => ({
      ...actual.useDocumentJobs(),
      summary: { activeCount: mockDocumentJobsActive ? 2 : 0, unresolvedCount: 0 },
      total: mockDocumentJobsActive ? 2 : 0,
      unresolvedCount: 0,
    }),
  };
});
const mockCancelMutateAsync = jest.fn();
const mockRetryMutateAsync = jest.fn();
const mockResendMutateAsync = jest.fn();
// A jest.fn() (rather than the hardcoded object the mock used to return)
// so a single test can flip approval status via mockReturnValue and prove
// the render-level gate itself reacts, not just the nav's disabled flag.
const mockUseMessageSenderApproval = jest.fn();
const mockUseAllClients = jest.fn();
const mockUseSystemTemplates = jest.fn();
const mockUseSystemTemplate = jest.fn();
const mockUseGetAuthUser = jest.fn();
const mockUpdateSystemTemplate = jest.fn();
const mockTriggerRulesManager = jest.fn(() => null);

function mockAuthUser(data: Record<string, unknown> | null) {
  mockUseGetAuthUser.mockReturnValue({
    data,
    isPending: false,
    isLoading: false,
    isFetching: false,
    isError: false,
  });
}

const mockRouterPush = jest.fn();
let mockSearchParams = new URLSearchParams();
jest.mock("next/navigation", () => {
  const router = { push: (...args: unknown[]) => mockRouterPush(...args), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
  return { ...jest.requireActual("next/navigation"), useSearchParams: () => mockSearchParams,
    usePathname: () => "/messages", useRouter: () => router };
});

// Radix Popper (the hover card) measures with ResizeObserver, which jsdom lacks.
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => mockUseGetAuthUser(),
}));

// The deep-link tests only need to know which section rendered; their own
// data hooks are not part of this page's fixtures.
jest.mock("@/components/app/messages/MessageTenantApplicationSettings", () => ({
  MessageTenantApplicationSettings: () => null,
}));
jest.mock("@/components/app/messages/TriggerRulesManager", () => ({
  TriggerRulesManager: () => mockTriggerRulesManager(),
}));

jest.mock("@/components/app/messages/MessageApprovalGate", () => ({
  // Mirrors the real component's branching (children when approved/loading,
  // otherwise a stand-in for MessageApprovalRequiredNotice) instead of always
  // rendering children, so tests can assert the gate actually blocks content.
  MessageApprovalGate: ({
    children,
    dataComponent,
    enabled = true,
  }: {
    children: ReactNode;
    dataComponent: string;
    enabled?: boolean;
  }) => {
    const { data, isLoading } = mockUseMessageSenderApproval();
    return !enabled || isLoading || data?.isApproved ? (
      children
    ) : (
      <div data-testid="approval-gate-blocked" data-component={dataComponent} />
    );
  },
  useMessageSenderApproval: () => mockUseMessageSenderApproval(),
}));

jest.mock("@/features/message-templates/hooks/use-message-templates", () => ({
  useMessageTemplates: () => mockUseMessageTemplates(),
}));

jest.mock("@/services/api", () => ({
  ...jest.requireActual("@/services/api"),
  messageDeliveryApi: { checkSmsDuplicate: jest.fn(), sendSms: jest.fn() },
}));

jest.mock("@/features/clients/hooks/use-clients", () => ({
  useAllClients: () => mockUseAllClients(),
}));

jest.mock("@/hooks/useClients", () => ({
  useAllClients: () => mockUseAllClients(),
}));

jest.mock("@/features/system-templates/hooks", () => ({
  useSystemTemplate: (key: string) => mockUseSystemTemplate(key),
  useSystemTemplates: () => mockUseSystemTemplates(),
  useUpdateSystemTemplate: () => ({ mutateAsync: mockUpdateSystemTemplate, isPending: false }),
}));

jest.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));

jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
  useMessageHistory: jest.fn(),
  useRetryMessageHistory: jest.fn(),
  useUpcomingMessageTriggerJobs: jest.fn(),
  useCancelUpcomingMessageTriggerJob: jest.fn(),
  useResendMessageTriggerJob: jest.fn(),
}));

// Mirrors the SplitLayout mock in TriggerRulesManager.test.tsx: forces compact
// mode so useSplitLayoutSelection never auto-selects the first row, and renders
// both the list and detail children unconditionally so both are queryable.
jest.mock("@/components/app/v3", () => {
  const React = jest.requireActual("react");
  const actual = jest.requireActual("@/components/app/v3");

  return {
    ...actual,
    SplitLayout: ({
      children,
      hasSelection,
      onBack,
      onModeChange,
    }: {
      children: ReactNode;
      hasSelection?: boolean;
      onBack?: () => void;
      onModeChange?: (mode: "desktop" | "compact") => void;
    }) => {
      React.useLayoutEffect(() => {
        onModeChange?.("compact");
      }, [onModeChange]);

      return (
        <div data-testid="split-layout" data-has-selection={hasSelection ? "true" : "false"}>
          {hasSelection ? (
            <button type="button" onClick={onBack}>
              목록으로 돌아가기
            </button>
          ) : null}
          {children}
        </div>
      );
    },
  };
});

jest.mock("@/components/app/ui/TwoButtonModal", () => ({
  TwoButtonModal: ({
    open,
    title,
    description,
    approvalLabel,
    cancelLabel,
    onApprove,
    onOpenChange,
  }: {
    open: boolean;
    title: ReactNode;
    description: ReactNode;
    approvalLabel: ReactNode;
    cancelLabel: ReactNode;
    onApprove: () => void;
    onOpenChange: (open: boolean) => void;
  }) =>
    open ? (
      <div role="alertdialog">
        <h2>{title}</h2>
        <p>{description}</p>
        <button type="button" onClick={() => onOpenChange(false)}>
          {cancelLabel}
        </button>
        <button type="button" onClick={onApprove}>
          {approvalLabel}
        </button>
      </div>
    ) : null,
}));

// The relative-date Select is Radix-based; no existing test in this repo drives
// it directly. Replace it with a plain button-per-option so "1일전" etc. are
// directly clickable without needing pointer-capture/scrollIntoView polyfills.
jest.mock("@/components/ui/select", () => {
  const SelectChangeContext = createContext<(value: string) => void>(() => {});

  function Select({
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    children: ReactNode;
  }) {
    return <SelectChangeContext.Provider value={onValueChange}>{children}</SelectChangeContext.Provider>;
  }
  function SelectTrigger({ children }: { children: ReactNode }) {
    return <>{children}</>;
  }
  function SelectContent({ children }: { children: ReactNode }) {
    return <>{children}</>;
  }
  function SelectValue() {
    return null;
  }
  function SelectItem({ value, children }: { value: string; children: ReactNode }) {
    const onValueChange = useContext(SelectChangeContext);
    return (
      <button type="button" onClick={() => onValueChange(value)}>
        {children}
      </button>
    );
  }

  return { Select, SelectTrigger, SelectContent, SelectItem, SelectValue };
});

const mockedUseMessageHistory = jest.mocked(useMessageHistory);
const mockedUseUpcomingMessageTriggerJobs = jest.mocked(useUpcomingMessageTriggerJobs);
const mockedUseRetryMessageHistory = jest.mocked(useRetryMessageHistory);
const mockedUseCancelUpcomingMessageTriggerJob = jest.mocked(useCancelUpcomingMessageTriggerJob);
const mockedUseResendMessageTriggerJob = jest.mocked(useResendMessageTriggerJob);

function buildUpcomingJob(overrides: Partial<UpcomingMessageTriggerJob> = {}): UpcomingMessageTriggerJob {
  return {
    id: "job-1",
    ruleId: "rule-1",
    ruleName: "제공기록지 안내",
    eventType: "SERVICE_START",
    offsetType: "SAME_DAY",
    offsetDays: 0,
    recipientType: "CLIENT",
    recipientPhone: "010-1111-2222",
    templateKey: "SERVICE_INFO",
    status: "pending",
    scheduledFor: "2026-08-20T01:00:00.000Z",
    sentAt: null,
    canceledAt: null,
    cancelReason: null,
    clientId: 1,
    employeeScheduleId: null,
    payload: {
      clientId: 1,
      clientName: "김서연",
      memberId: "member-1",
      recipientName: "김서연",
      recipientPhone: "010-1111-2222",
      templateVariables: {},
    },
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

function buildManualJob(overrides: Partial<UpcomingMessageTriggerJob> = {}): UpcomingMessageTriggerJob {
  return buildUpcomingJob({
    id: "log:55",
    ruleId: "manual-sms:55",
    ruleName: "수동 예약 발송",
    recipientPhone: "010-3333-4444",
    payload: {
      clientId: 3,
      clientName: "박지민",
      memberId: "message-log:55",
      recipientName: "박지민",
      recipientPhone: "010-3333-4444",
      templateVariables: {},
    },
    ...overrides,
  });
}

function buildHistoryRecord(overrides: Partial<MessageLogRecord> = {}): MessageLogRecord {
  return {
    id: 101,
    provider: "aligo_sms",
    templateKey: "SERVICE_INFO",
    triggerJobId: null,
    receiver: "01055556666",
    clientId: 2,
    recipientPhone: "010-5555-6666",
    messageBody: "안내 메시지입니다.",
    variables: {},
    status: "sent",
    aligoMid: null,
    errorMessage: null,
    attempts: 1,
    lastAttemptAt: "2026-08-01T00:00:00.000Z",
    nextRetryAt: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ruleId: null,
    ruleName: null,
    eventType: null,
    offsetType: null,
    offsetDays: 0,
    scheduledFor: null,
    recipientType: null,
    recipientName: "이하은",
    clientName: null,
    employeeName: null,
    ...overrides,
  };
}

function buildSystemTemplate(overrides: Record<string, unknown> = {}) {
  return {
    id: "system-template-1",
    templateKey: "GREETING",
    name: "인사(소개)",
    description: "초기 문의 안내",
    content: "안녕하세요 {{name}}",
    requiredVariables: [],
    customVariables: [],
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

function mockData({
  upcoming = [],
  history = [],
  upcomingLoading = false,
  historyLoading = false,
}: {
  upcoming?: UpcomingMessageTriggerJob[];
  history?: MessageLogRecord[];
  upcomingLoading?: boolean;
  historyLoading?: boolean;
} = {}) {
  mockedUseUpcomingMessageTriggerJobs.mockReturnValue({
    data: upcomingLoading ? undefined : upcoming,
    isLoading: upcomingLoading,
  } as unknown as ReturnType<typeof useUpcomingMessageTriggerJobs>);
  mockedUseMessageHistory.mockReturnValue({
    data: historyLoading ? undefined : history,
    isLoading: historyLoading,
    isError: false,
  } as unknown as ReturnType<typeof useMessageHistory>);
}

function goToHistorySection() {
  const navButtons = screen.getAllByRole("button", { name: "발송 기록" });
  fireEvent.click(navButtons[0]);
}

it("offers template creation above settings without selecting it on the messages page", () => {
  mockData();
  const { container } = render(<MessagesPage />);
  const nav = container.querySelector('[data-slot="section-nav-desktop"]') as HTMLElement;
  const buttons = within(nav).getAllByRole("button");
  const create = within(nav).getByRole("button", { name: "템플릿 만들기" });
  expect(create).toHaveAttribute("aria-pressed", "false");
  expect(buttons[buttons.indexOf(create) + 1]).toHaveTextContent("설정");
  fireEvent.click(create);
  expect(mockRouterPush).toHaveBeenCalledWith("/messages/templates/new");
});

function getZoneContainer(zone: "upcoming" | "past") {
  const suffix = zone === "upcoming" ? "zone-upcoming" : "zone-past";
  return document.querySelector(
    `[data-component="desktop_messages_sections_split-layout_list-panel-3_${suffix}"]`,
  );
}

// The zone/header count pills keep the same data-component in both the
// skeleton and settled state (see page.tsx), so a single query finds the
// node either way; tests distinguish state via data-slot="skeleton"/text.
function getCountNode(dataComponent: string) {
  return document.querySelector(`[data-component="${dataComponent}"]`);
}

// Scopes "발송 취소" button queries to the detail panel: once the past-status
// filter tabs read the same badge wording (see MESSAGE_RECORD_STATUS_FILTER_LABELS),
// the "취소" tab and the upcoming-job cancel-trigger button share the exact
// text "발송 취소", so an unscoped role query would match both.
function getDetailPanel() {
  return document.querySelector(
    '[data-component="desktop_messages_sections_split-layout_detail-panel"]',
  );
}

beforeEach(() => {
  mockDocumentJobsActive = false;
  mockTriggerRulesManager.mockClear();
  mockSearchParams = new URLSearchParams();
  document.cookie = "selected_branch_id=branch-test; path=/";
  mockAuthUser({ id: "user-1", role: "user", branchRole: "manager" });
  mockUpdateSystemTemplate.mockResolvedValue(undefined);
  mockToast.mockReset();
  mockCancelMutateAsync.mockReset();
  mockCancelMutateAsync.mockResolvedValue({ id: "job-1", status: "canceled" });
  mockRetryMutateAsync.mockReset();
  mockRetryMutateAsync.mockResolvedValue({ id: 101, status: "sent" });
  mockResendMutateAsync.mockReset();
  mockResendMutateAsync.mockResolvedValue({ id: "job-uuid", status: "sent", reason: null });
  mockUseMessageSenderApproval.mockReset();
  mockUseMessageSenderApproval.mockReturnValue({
    data: {
      approvalStatus: "approved",
      isApproved: true,
      canRequest: false,
      requestedAt: null,
      approvedAt: "2026-01-01T00:00:00.000Z",
    },
    isLoading: false,
  });
  mockUseAllClients.mockReturnValue({ data: [], isLoading: false });
  mockUseMessageTemplates.mockReturnValue({ data: [], isLoading: false });
  mockUseSystemTemplates.mockReturnValue({ data: [], isLoading: false, isError: false });
  mockUseSystemTemplate.mockReturnValue({ data: undefined, isLoading: false, isError: false });

  mockedUseRetryMessageHistory.mockReturnValue({
    mutateAsync: mockRetryMutateAsync,
    isPending: false,
  } as unknown as ReturnType<typeof useRetryMessageHistory>);
  mockedUseCancelUpcomingMessageTriggerJob.mockReturnValue({
    mutateAsync: mockCancelMutateAsync,
    isPending: false,
  } as unknown as ReturnType<typeof useCancelUpcomingMessageTriggerJob>);
  mockedUseResendMessageTriggerJob.mockReturnValue({
    mutateAsync: mockResendMutateAsync,
    isPending: false,
  } as unknown as ReturnType<typeof useResendMessageTriggerJob>);

  mockData();
});

describe("MessagesPage template identity on SMS send", () => {
  const originalRandomUUID = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
  beforeAll(() => Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID }));
  afterAll(() => {
    if (originalRandomUUID) Object.defineProperty(globalThis.crypto, "randomUUID", originalRandomUUID);
    else Reflect.deleteProperty(globalThis.crypto, "randomUUID");
  });

  it.each([
    ["system", { kind: "system", key: "GREETING" }],
    ["branch", { kind: "branch", id: "branch-greeting" }],
  ] as const)("uses the selected %s reference in the duplicate check and send", async (kind, templateRef) => {
    const message = "안녕하세요.";
    const template = buildSystemTemplate({ name: "같은 인사", content: message });
    mockUseSystemTemplates.mockReturnValue({ data: [template], isLoading: false, isError: false });
    mockUseSystemTemplate.mockReturnValue({ data: template, isLoading: false, isError: false });
    mockUseMessageTemplates.mockReturnValue({ data: [{ id: "branch-greeting", name: "같은 인사", content: message, variables: [] }] });
    const check = jest.mocked(messageDeliveryApi.checkSmsDuplicate);
    const send = jest.mocked(messageDeliveryApi.sendSms);
    check.mockReset().mockResolvedValue({ checkedAt: "2026-11-06T12:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "a".repeat(64) });
    send.mockReset().mockResolvedValue({
      provider: "aligo_sms", triggerType: "immediate", request: { receiver: "", msgType: "SMS", testMode: false },
      result: { resultCode: 1, message: "accepted", successCount: 1, errorCount: 0 },
    });
    render(<MessagesPage />);
    if (kind === "branch") fireEvent.click(screen.getByRole("button", { name: "지점 템플릿" }));
    fireEvent.click(screen.getByRole("button", { name: /같은 인사/ }));
    fireEvent.click(screen.getByRole("combobox", { name: "휴대 전화번호" }));
    const phone = await screen.findByLabelText("휴대 전화번호 검색");
    fireEvent.change(phone, { target: { value: "01011112222" } });
    fireEvent.keyDown(phone, { key: "Enter" });
    const submit = screen.getByRole("button", { name: "즉시 발송" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const sent = send.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ receiver: "010-1111-2222", message, templateRef });
    expect(check).toHaveBeenCalledWith(sent, "branch-test");
  });

  it("says why from the header button when a value is still unfilled, and sends nothing", async () => {
    const template = {
      id: "branch-nickname", name: "별명 인사", content: "{{nickname}}님 안녕하세요.",
      variables: ["nickname", "phone"].map((key) => ({ key, label: key, type: "text", required: false })),
    };
    mockUseSystemTemplates.mockReturnValue({ data: [], isLoading: false, isError: false });
    mockUseMessageTemplates.mockReturnValue({ data: [template] });
    const check = jest.mocked(messageDeliveryApi.checkSmsDuplicate);
    const send = jest.mocked(messageDeliveryApi.sendSms);
    check.mockReset();
    send.mockReset();
    render(<MessagesPage />);
    fireEvent.click(screen.getByRole("button", { name: "지점 템플릿" }));
    fireEvent.click(screen.getByRole("button", { name: /별명 인사/ }));
    fireEvent.click(screen.getByRole("combobox", { name: "휴대 전화번호" }));
    const phone = await screen.findByLabelText("휴대 전화번호 검색");
    fireEvent.change(phone, { target: { value: "01011112222" } });
    fireEvent.keyDown(phone, { key: "Enter" });
    const submit = screen.getByRole("button", { name: "즉시 발송" });
    await waitFor(() => expect(submit).toBeEnabled());

    fireEvent.click(submit);

    expect(await screen.findByText("아직 채워지지 않은 값이 있어요. 빈 칸을 입력하거나 본문을 고쳐 주세요")).toBeInTheDocument();
    expect(check).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("MessagesPage template send responsive layout", () => {
  function selectSendTemplate() {
    const template = buildSystemTemplate({
      templateKey: "CONTRACT_REMINDER",
      name: "계약서 작성 요청",
      content: "{{name}}님 계약서를 작성해 주세요.",
    });
    mockUseSystemTemplates.mockReturnValue({ data: [template], isLoading: false, isError: false });
    mockUseSystemTemplate.mockReturnValue({ data: template, isLoading: false, isError: false });
    render(<MessagesPage />);
    fireEvent.click(screen.getByRole("button", { name: /계약서 작성 요청/ }));
  }

  function tabElements() {
    const root = document.querySelector('[data-component="desktop_messages_sections_template-detail-tabpanes"]')!;
    const track = root.firstElementChild!;
    const details = track.querySelector('[data-panel="details"]')!;
    return { root, track, details };
  }

  it("stacks shrinkable columns at natural height below xl and keeps the xl layout", () => {
    selectSendTemplate();
    const layout = document.querySelector('[data-component="desktop_messages_sections_template-send-layout"]');
    const form = document.querySelector('[data-component="desktop_messages_sections_template-send-form"]');
    expect(layout).toHaveClass("grid-cols-[minmax(0,1fr)]", "xl:h-full", "xl:min-h-0", "xl:grid-cols-[minmax(14rem,0.85fr)_minmax(0,1.45fr)]");
    expect(layout).not.toHaveClass("h-full");
    expect(layout).not.toHaveClass("min-h-0");
    expect(form).toHaveClass("max-xl:min-w-0", "xl:h-full");
    expect(form).not.toHaveClass("h-full");

    const { root, track, details } = tabElements();
    expect(root).toHaveClass("overflow-hidden", "flex", "max-xl:flex-none", "xl:min-h-0", "xl:flex-1");
    expect(track).toHaveClass("min-w-0", "flex-1", "xl:min-h-0");
    expect(details).toHaveClass("min-w-0", "xl:h-full", "xl:min-h-0");
    for (const element of [root, track, details]) {
      for (const className of ["h-full", "min-h-0"]) {
        expect(element).not.toHaveClass(className);
      }
    }
  });

  it.each(["send", "templates"])("keeps preview height constrained in the %s section", (section) => {
    selectSendTemplate();
    if (section === "templates") {
      fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);
      fireEvent.click(screen.getByRole("button", { name: /계약서 작성 요청/ }));
      const { root, track, details } = tabElements();
      expect(root).toHaveClass("min-h-0", "shrink-0");
      expect(root).not.toHaveClass("max-xl:flex-none");
      expect(track).toHaveClass("min-h-0");
      expect(details).toHaveClass("min-h-0");
    }
    fireEvent.click(screen.getByRole("tab", { name: "미리보기" }));
    const { root, track, details } = tabElements();
    expect(root).toHaveClass("overflow-hidden", "flex", "min-h-0", "flex-1");
    expect(root).not.toHaveClass("max-xl:flex-none");
    expect(track).toHaveClass("min-h-0", "flex-1");
    expect(details).toHaveClass("h-full", "min-h-0");
    expect(track.querySelector('[data-panel="preview"]')).toHaveClass("h-full", "min-h-0", "overflow-y-auto");
  });
});

describe("messages status StatMinis", () => {
  function stats() {
    const bar = document.querySelector('[data-component="desktop_messages_sections_stats"]');
    expect(bar).toBeInTheDocument();
    return bar as HTMLElement;
  }

  function expectCounts(values: string[]) {
    const [jobs, ...cards] = Array.from(stats().children);
    expect(jobs).toBe(screen.getByRole("button", { name: "전자문서 처리중 작업 보기" }));
    expect(cards).toHaveLength(values.length);
    values.forEach((value, index) => expect(cards[index]).toHaveTextContent(value));
  }

  it("is the first page row and counts tabs ignoring the active tab but applying list search/date filters", () => {
    mockData({
      upcoming: [buildUpcomingJob()],
      history: [
        buildHistoryRecord({ recipientName: "김서연" }),
        buildHistoryRecord({ id: 102, status: "failed", recipientName: "김서연" }),
        buildHistoryRecord({ id: 103, status: "canceled", recipientName: "김서연", lastAttemptAt: "2025-08-01T00:00:00.000Z" }),
        buildHistoryRecord({ id: 104, recipientName: "다른고객" }),
      ],
    });
    render(<MessagesPage />);
    expect(stats().parentElement?.firstElementChild).toBe(stats());
    expectCounts(["5건전체", "1건예정", "2건발송 성공", "1건발송 실패", "1건발송 취소"]);
    goToHistorySection();
    fireEvent.change(screen.getByLabelText("검색어"), { target: { value: "김서연" } });
    fireEvent.click(screen.getByRole("button", { name: "2026년" }));
    fireEvent.click(screen.getByRole("button", { name: "발송 실패" }));
    expectCounts(["3건전체", "1건예정", "1건발송 성공", "1건발송 실패", "0건발송 취소"]);
    expect(getCountNode("desktop_messages_sections_history-list-count")).toHaveTextContent("1건");
    expect(getZoneContainer("upcoming")).not.toBeInTheDocument();
  });

  it("shows unknown only for tabs needing a failed source without cached data", () => {
    mockData({ upcoming: [buildUpcomingJob()] });
    mockedUseMessageHistory.mockReturnValue({ data: undefined, isError: true, isLoading: false } as unknown as ReturnType<typeof useMessageHistory>);
    render(<MessagesPage />);
    expectCounts(["—건전체", "1건예정", "—건발송 성공", "—건발송 실패", "—건발송 취소"]);
  });

  it("retains cached counts on a refetch failure and marks a full source as a lower bound", () => {
    mockData({ history: Array.from({ length: 200 }, (_, id) => buildHistoryRecord({ id })) });
    mockedUseMessageHistory.mockReturnValue({ ...mockedUseMessageHistory(), isError: true } as ReturnType<typeof useMessageHistory>);
    render(<MessagesPage />);
    expectCounts(["200+건전체", "0건예정", "200+건발송 성공", "0+건발송 실패", "0+건발송 취소"]);
  });

  it("keeps history totals known when only the upcoming source fails without a cache", () => {
    mockData({ history: [buildHistoryRecord()] });
    mockedUseUpcomingMessageTriggerJobs.mockReturnValue({ data: undefined, isError: true, isLoading: false } as unknown as ReturnType<typeof useUpcomingMessageTriggerJobs>);
    render(<MessagesPage />);
    expectCounts(["—건전체", "—건예정", "1건발송 성공", "0건발송 실패", "0건발송 취소"]);
  });

  it("marks upcoming and all as lower bounds when the upcoming source reaches its limit", () => {
    mockData({ upcoming: Array.from({ length: 200 }, (_, index) => buildUpcomingJob({ id: `job-${index}` })) });
    render(<MessagesPage />);
    expectCounts(["200+건전체", "200+건예정", "0건발송 성공", "0건발송 실패", "0건발송 취소"]);
    expect(mockedUseMessageHistory).toHaveBeenLastCalledWith(200);
    expect(mockedUseUpcomingMessageTriggerJobs).toHaveBeenLastCalledWith(200);
  });

  it("renders the active document jobs card before all status cards", () => {
    mockDocumentJobsActive = true;
    render(<MessagesPage />);
    expect(stats().firstElementChild).toBe(screen.getByRole("button", { name: "전자문서 처리중 작업 보기" }));
    expect(stats().children).toHaveLength(6);
  });
});

describe("messages page — narrow viewport layout (below md)", () => {
  const SPLIT_MIN_HEIGHT = "max-md:min-h-[calc(100vh-calc(160px*var(--glint-ui-scale,1)))]";

  function region() {
    const node = document.querySelector('[data-slot="page-scroll-region"]');
    expect(node).toBeInTheDocument();
    return node as HTMLElement;
  }

  it("scrolls the page content below md and disappears from the layout at md and up", () => {
    render(<MessagesPage />);
    expect(region()).toHaveClass("contents", "max-md:flex", "max-md:min-h-0", "max-md:flex-1", "max-md:flex-col", "max-md:overflow-y-auto");
    expect(region().firstElementChild).toBe(document.querySelector('[data-component="desktop_messages_sections_stats"]'));
    expect(region().lastElementChild).toBe(document.querySelector('[data-slot="page-sections"]'));
    expect(region().parentElement).toHaveAttribute("data-component", "desktop_messages_sections");
    // SplitLayout measures its parent's box; the `contents` region must never be that parent.
    expect(region().querySelectorAll(':scope > [data-testid="split-layout"]')).toHaveLength(0);
  });

  it("gives every section a viewport-tall split area so the detail panel is not squeezed by the stats", () => {
    render(<MessagesPage />);
    const sections = document.querySelector('[data-slot="page-sections"]') as HTMLElement;
    expect(sections).toHaveClass("flex-1", "min-h-0", "lg:flex-row", SPLIT_MIN_HEIGHT);

    goToHistorySection();
    expect(document.querySelector('[data-slot="page-sections"]')).toBe(sections);
    expect(sections).toHaveClass(SPLIT_MIN_HEIGHT);
  });
});

describe("messages page — server system-template catalog", () => {
  it("wires both server recipient groups into the real template list in catalog order", () => {
    const entries = [
      ["GREETING", "첫 인사"],
      ["SERVICE_INFO", "서비스 내용 안내"],
      ["PRICE_INFO", "서비스 비용 안내"],
      ["REMINDER", "리마인드"],
      ["THANKS", "입금 확인 및 예약 완료 안내"],
      ["INFO", "산모 정보 요청"],
      ["CONTRACT_GUIDE", "계약서 작성 안내"],
      ["CONTRACT_REMINDER", "계약서 작성 요청"],
      ["MATERNAL_NOTICE", "산모님 안내문"],
      ["SERVICE_END_NOTICE", "서비스 종료 안내"],
      ["SURVEY", "모니터링 설문"],
      ["PROVIDER_NOTICE", "제공인력 안내문"],
      ["SERVICE_RECORD_LINK", "제공기록지 작성 요청"],
      ["SERVICE_RECORD_REMINDER", "제공기록지 미작성 알림"],
    ];
    const templates = entries.map(([templateKey, name], index) => buildSystemTemplate({
      templateKey, name, group: index < 11 ? "mother" : "provider", groupLabel: index < 11 ? "산모 대상" : "제공인력 대상",
    }));
    mockUseSystemTemplates.mockReturnValue({ data: templates, isLoading: false, isError: false });
    const { container } = render(<MessagesPage />);
    fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);
    const list = container.querySelector('[data-component="desktop_messages_sections_split-layout_list-panel-4_templates-list_slots"]') as HTMLElement;
    expect(within(list).getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["산모 대상", "제공인력 대상"]);
    const rows = within(list).getAllByRole("button");
    expect(rows).toHaveLength(14);
    rows.forEach((row, index) => expect(within(row).getByText(entries[index][1])).toBeInTheDocument());
  });

  describe("missed-record reminder templates", () => {
    const providerGroup = { group: "provider", groupLabel: "제공인력 대상" };
    const reminder = buildSystemTemplate({
      id: "system-template-reminder",
      templateKey: "SERVICE_RECORD_REMINDER",
      name: "제공기록지 미작성 알림",
      description: "기록이 제출되지 않은 날의 다음 날 오전 9시에 제공인력에게 발송",
      content: "{{employeeName}} 관리사님, {{clientName}} 산모님의 {{missedDate}} 제공기록지가 아직 제출되지 않았습니다.",
      requiredVariables: [
        { key: "employeeName", label: "관리사님 성함", required: true, type: "text" },
        { key: "clientName", label: "산모님 성함", required: true, type: "text" },
        { key: "missedDate", label: "미제출 날짜", required: true, type: "text" },
      ],
      ...providerGroup,
    });
    const missedDates = buildSystemTemplate({
      id: "system-template-missed-dates",
      templateKey: "SERVICE_RECORD_MISSED_DATES",
      name: "제공기록지 미제출 날짜 안내",
      description: "서비스 종료일 오전 9시에, 제출되지 않은 날짜가 있는 제공인력에게 발송",
      content: "{{employeeName}} 관리사님, 오늘은 {{clientName}} 산모님의 서비스 종료일입니다. 미제출: {{missedDates}}",
      requiredVariables: [
        { key: "employeeName", label: "관리사님 성함", required: true, type: "text" },
        { key: "clientName", label: "산모님 성함", required: true, type: "text" },
        { key: "missedDates", label: "미제출 날짜 목록", required: true, type: "text" },
      ],
      ...providerGroup,
    });
    const previewText = '[data-component="desktop_messages_sections_section-content_templates-section_split-layout_detail-panel_preview_preview-message-text"]';

    it.each([
      {
        name: "제공기록지 미작성 알림",
        template: reminder,
        body: "{{employeeName}} 관리사님, {{clientName}} 산모님의 {{missedDate}} 제공기록지가 아직 제출되지 않았습니다.",
        variableLabels: ["관리사님 성함", "산모님 성함", "미제출 날짜"],
      },
      {
        name: "제공기록지 미제출 날짜 안내",
        template: missedDates,
        body: "{{employeeName}} 관리사님, 오늘은 {{clientName}} 산모님의 서비스 종료일입니다. 미제출: {{missedDates}}",
        variableLabels: ["관리사님 성함", "산모님 성함", "미제출 날짜 목록"],
      },
    ])("shows $name under 제공인력 대상 with description, variable chips, body, 직접 발송 불가 and a phone preview", async ({ template, body, variableLabels }) => {
      mockUseSystemTemplates.mockReturnValue({ data: [reminder, missedDates], isLoading: false, isError: false });
      mockUseSystemTemplate.mockImplementation((key: string) => ({
        data: [reminder, missedDates].find((item) => item.templateKey === key),
        isLoading: false,
        isError: false,
      }));
      const { container } = render(<MessagesPage />);
      fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);

      const list = container.querySelector('[data-component="desktop_messages_sections_split-layout_list-panel-4_templates-list_slots"]') as HTMLElement;
      expect(within(list).getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["제공인력 대상"]);
      const rows = within(list).getAllByRole("button");
      expect(rows).toHaveLength(2);
      rows.forEach((row) => expect(within(row).getByText("직접 발송 불가")).toBeInTheDocument());
      const row = within(list).getByRole("button", { name: new RegExp(template.name) });
      expect(row).toHaveTextContent(template.description);

      fireEvent.click(row);
      // The variable chips are mounted by the editor after the first paint.
      await waitFor(() => expect(readContent()).toBe(body));
      for (const label of variableLabels) {
        expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      }
      expect(document.querySelector('[data-component="desktop_messages_sections_template-detail-send-availability"]'))
        .toHaveTextContent("이 화면에서는 직접 발송할 수 없습니다.");

      fireEvent.click(screen.getByRole("tab", { name: "미리보기" }));
      expect(document.querySelector(previewText)).toHaveTextContent(body);
    });
  });

  it("saves only the newly selected template's content and variables after switching editors", async () => {
    mockAuthUser({ id: "owner-1", role: "owner" });
    const secondVariables = [{ key: "second", label: "두 번째 변수", required: true }];
    const templates = [
      buildSystemTemplate({ templateKey: "FUTURE_TEMPLATE_A", name: "첫 서버 템플릿", content: "첫 번째 본문" }),
      buildSystemTemplate({ templateKey: "FUTURE_TEMPLATE", name: "새 서버 템플릿", content: "두 번째 본문", customVariables: secondVariables }),
    ];
    mockUseSystemTemplates.mockReturnValue({
      data: templates,
      isLoading: false,
      isError: false,
    });
    mockUseSystemTemplate.mockImplementation((key: string) => ({
      data: templates.find((template) => template.templateKey === key),
      isLoading: false,
      isError: false,
    }));
    render(<MessagesPage />);
    fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);
    fireEvent.click(screen.getByText("첫 서버 템플릿"));
    replaceContent("첫 번째 미저장 수정");
    fireEvent.click(screen.getByText("새 서버 템플릿"));
    expect(readContent()).toBe("두 번째 본문");
    replaceContent("두 번째 수정 {{second}}");
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(mockUpdateSystemTemplate).toHaveBeenCalledWith({
      key: "FUTURE_TEMPLATE",
      content: "두 번째 수정 {{second}}",
      customVariables: secondVariables,
      scope: "branch",
      branchId: "branch-test",
    }));
  });

  it("renders server-added keys and routes SERVICE_END_NOTICE through the receipt-link form", () => {
    mockUseSystemTemplates.mockReturnValue({
      data: [
        buildSystemTemplate({
          templateKey: "SERVICE_END_NOTICE",
          name: "서비스 종료 안내",
          content: "영수증 링크: {{receiptUrl}}",
        }),
        buildSystemTemplate({
          templateKey: "FUTURE_TEMPLATE",
          name: "새 서버 템플릿",
          content: "미래 템플릿 본문",
        }),
      ],
      isLoading: false,
      isError: false,
    });
    mockUseSystemTemplate.mockReturnValue({
      data: buildSystemTemplate({
        templateKey: "SERVICE_END_NOTICE",
        name: "서비스 종료 안내",
        content: "영수증 링크: {{receiptUrl}}",
      }),
      isLoading: false,
      isError: false,
    });

    render(<MessagesPage />);

    expect(screen.getAllByText("서비스 종료 안내").length).toBeGreaterThan(0);
    expect(screen.getAllByText("새 서버 템플릿").length).toBeGreaterThan(0);
    expect(screen.queryByText("인사(소개)")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /서비스 종료 안내/ }));

    expect(screen.queryByText("이 화면에서는 직접 발송할 수 없습니다.")).not.toBeInTheDocument();
    expect(screen.getByText("산모님 성함")).toBeInTheDocument();
    expect(screen.getByText("산모님 전화번호")).toBeInTheDocument();
    expect(screen.getAllByText("서비스 종료 안내").length).toBeGreaterThan(0);
    expect(screen.queryByText("제공기록지 작성 링크")).not.toBeInTheDocument();
  });

  it("keeps cached rows and the editor draft visible when the catalog refetch fails", () => {
    mockAuthUser({ id: "owner-1", role: "owner" });
    const template = buildSystemTemplate({
      templateKey: "FUTURE_TEMPLATE",
      name: "새 서버 템플릿",
      content: "서버 본문",
    });
    mockUseSystemTemplates.mockReturnValue({
      data: [template],
      isLoading: false,
      isError: false,
    });
    mockUseSystemTemplate.mockReturnValue({ data: template, isLoading: false, isError: false });

    const { rerender } = render(<MessagesPage />);
    fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);
    fireEvent.click(screen.getByText("새 서버 템플릿"));

    replaceContent("임시로 수정한 본문");

    mockUseSystemTemplates.mockReturnValue({
      data: [template],
      isLoading: false,
      isError: true,
    });
    rerender(<MessagesPage />);

    expect(screen.getAllByText("새 서버 템플릿").length).toBeGreaterThan(0);
    expect(readContent()).toBe("임시로 수정한 본문");
    expect(screen.queryByText("기본 템플릿을 불러오지 못했습니다.")).not.toBeInTheDocument();
  });

  it("waits for fresh detail data before mounting an editable unknown template", () => {
    mockAuthUser({ id: "owner-1", role: "owner" });
    const listTemplate = buildSystemTemplate({
      templateKey: "FUTURE_TEMPLATE",
      name: "새 서버 템플릿",
      content: "목록의 오래된 본문",
    });
    const detailTemplate = buildSystemTemplate({
      templateKey: "FUTURE_TEMPLATE",
      name: "새 서버 템플릿",
      content: "상세의 최신 본문",
    });
    mockUseSystemTemplates.mockReturnValue({
      data: [listTemplate],
      isLoading: false,
      isError: false,
    });
    mockUseSystemTemplate.mockReturnValue({ data: undefined, isLoading: true, isError: false });

    const { rerender } = render(<MessagesPage />);
    fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);
    fireEvent.click(screen.getByText("새 서버 템플릿"));

    // The editor frame is mounted but locked: its label stays, only the values wait, and the
    // list's older text never becomes a draft.
    const lockedField = screen.getByRole("textbox", { name: "템플릿 내용" });
    expect(lockedField).toHaveAttribute("contenteditable", "false");
    expect(readContent()).toBe("");
    expect(screen.queryByText("선택한 템플릿 정보를 불러오지 못했습니다.")).not.toBeInTheDocument();
    const title = screen.getByRole("heading", { name: listTemplate.name });
    const loading = screen.getByRole("status", { name: "템플릿 내용을 불러오는 중" });
    const detail = loading.closest('[data-slot="detail-panel"]');
    const footerAction = screen.getByRole("button", { name: "저장" });
    expect(detail).toContainElement(title);
    expect(footerAction).toBeDisabled();
    expect(screen.getByRole("button", { name: "되돌리기" })).toBeDisabled();
    mockUpdateSystemTemplate.mockClear();
    fireEvent.click(footerAction);
    expect(mockUpdateSystemTemplate).not.toHaveBeenCalled();

    mockUseSystemTemplate.mockReturnValue({ data: detailTemplate, isLoading: false, isError: false });
    rerender(<MessagesPage />);

    expect(readContent()).toBe("상세의 최신 본문");
    expect(screen.getByRole("textbox", { name: "템플릿 내용" })).toBe(lockedField);
    expect(screen.getByRole("heading", { name: listTemplate.name })).toBe(title);
    expect(screen.getByRole("button", { name: "저장" })).toBe(footerAction);
    expect(footerAction).toBeDisabled();
    expect(loading).not.toBeInTheDocument();
  });

  it("ignores an earlier template response while the selected template is still loading", () => {
    mockAuthUser({ id: "owner-1", role: "owner" });
    const first = buildSystemTemplate({ templateKey: "FUTURE_TEMPLATE_A", name: "첫 대상", content: "늦게 도착한 본문" });
    const second = buildSystemTemplate({ templateKey: "FUTURE_TEMPLATE", name: "다음 대상", content: "현재 선택 본문" });
    mockUseSystemTemplates.mockReturnValue({ data: [first, second], isLoading: false, isError: false });
    mockUseSystemTemplate.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    const { rerender } = render(<MessagesPage />);
    fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);
    fireEvent.click(screen.getByText("첫 대상"));
    fireEvent.click(screen.getByText("다음 대상"));

    mockUseSystemTemplate.mockReturnValue({ data: first, isLoading: true, isError: false });
    rerender(<MessagesPage />);
    expect(screen.getByRole("heading", { name: "다음 대상" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "템플릿 내용을 불러오는 중" })).toBeInTheDocument();
    // The earlier response is another template's text: it never reaches the locked editor.
    expect(screen.getByRole("textbox", { name: "템플릿 내용" })).toHaveAttribute("contenteditable", "false");
    expect(readContent()).toBe("");
    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();

    mockUseSystemTemplate.mockReturnValue({ data: second, isLoading: false, isError: false });
    rerender(<MessagesPage />);
    expect(readContent()).toBe("현재 선택 본문");
  });

  it("preserves a dirty draft when fresher detail data arrives and previews that draft", () => {
    mockAuthUser({ id: "owner-1", role: "owner" });
    const initialTemplate = buildSystemTemplate({
      templateKey: "FUTURE_TEMPLATE",
      name: "새 서버 템플릿",
      content: "처음 본문",
    });
    const refreshedTemplate = buildSystemTemplate({
      templateKey: "FUTURE_TEMPLATE",
      name: "새 서버 템플릿",
      content: "새로 받은 본문",
    });
    mockUseSystemTemplates.mockReturnValue({
      data: [initialTemplate],
      isLoading: false,
      isError: false,
    });
    mockUseSystemTemplate.mockReturnValue({ data: initialTemplate, isLoading: false, isError: false });

    const { rerender } = render(<MessagesPage />);
    fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);
    fireEvent.click(screen.getByText("새 서버 템플릿"));

    replaceContent("저장하지 않은 본문");

    mockUseSystemTemplate.mockReturnValue({ data: refreshedTemplate, isLoading: false, isError: false });
    rerender(<MessagesPage />);

    expect(readContent()).toBe("저장하지 않은 본문");
    fireEvent.click(screen.getByRole("tab", { name: "미리보기" }));
    expect(
      document.querySelector(
        '[data-component="desktop_messages_sections_section-content_templates-section_split-layout_detail-panel_preview_preview-message-text"]',
      ),
    ).toHaveTextContent("저장하지 않은 본문");
  });

  it("instruments the unsupported manual-send badge under the template item owner path", () => {
    const template = buildSystemTemplate({
      templateKey: "FUTURE_TEMPLATE",
      name: "새 서버 템플릿",
    });
    mockUseSystemTemplates.mockReturnValue({
      data: [template],
      isLoading: false,
      isError: false,
    });

    const { container } = render(<MessagesPage />);
    const badge = container.querySelector(
      '[data-component="desktop_messages_sections_split-layout_list-panel-4_templates-list_slots_template-item_status_badge"]',
    );

    expect(badge).toHaveTextContent("직접 발송 불가");
  });

  it("renders the successful backend template list without a frontend-only visibility filter", () => {
    mockUseSystemTemplates.mockReturnValue({
      data: [
        buildSystemTemplate({ templateKey: "CLIENT_WELCOME", name: "고객 등록 안내" }),
        buildSystemTemplate({ templateKey: "SERVICE_START_REMINDER", name: "서비스 시작 알림" }),
        buildSystemTemplate({ templateKey: "SERVICE_END_REMINDER", name: "서비스 종료 알림" }),
        buildSystemTemplate({ templateKey: "EMPLOYEE_ASSIGNED", name: "제공인력 배정 알림" }),
        buildSystemTemplate({ templateKey: "GREETING", name: "인사(소개)" }),
      ],
      isLoading: false,
      isError: false,
    });

    render(<MessagesPage />);

    expect(screen.getByText("고객 등록 안내")).toBeInTheDocument();
    expect(screen.getByText("서비스 시작 알림")).toBeInTheDocument();
    expect(screen.getByText("서비스 종료 알림")).toBeInTheDocument();
    expect(screen.getByText("제공인력 배정 알림")).toBeInTheDocument();
    expect(screen.getByText("인사(소개)")).toBeInTheDocument();
  });

  it.each([
    ["loading", { data: undefined, isLoading: true, isError: false }],
    ["error", { data: undefined, isLoading: false, isError: true }],
    ["missing", { data: undefined, isLoading: false, isError: false }],
  ])("does not silently fall back to legacy rows on %s", (_state, result) => {
    mockUseSystemTemplates.mockReturnValue(result);

    render(<MessagesPage />);

    expect(screen.queryByText("인사(소개)")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "템플릿 내용" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "즉시 발송" })).not.toBeInTheDocument();
  });

  it("does not silently select the first server row while the compact list is shown", () => {
    mockUseSystemTemplates.mockReturnValue({
      data: [buildSystemTemplate({ templateKey: "FUTURE_TEMPLATE", name: "새 서버 템플릿" })],
      isLoading: false,
      isError: false,
    });

    render(<MessagesPage />);

    expect(screen.getByTestId("split-layout")).toHaveAttribute("data-has-selection", "false");
    expect(screen.queryByRole("textbox", { name: "템플릿 내용" })).not.toBeInTheDocument();
  });
});

describe("messages page — merged 발송 기록 section", () => {
  it("renders both the upcoming and past zones with their rows", () => {
    mockData({
      upcoming: [buildUpcomingJob()],
      history: [buildHistoryRecord()],
    });

    render(<MessagesPage />);
    goToHistorySection();

    const upcomingZone = getZoneContainer("upcoming");
    const pastZone = getZoneContainer("past");
    expect(upcomingZone).not.toBeNull();
    expect(pastZone).not.toBeNull();
    expect(within(upcomingZone as HTMLElement).getByText("김서연")).toBeInTheDocument();
    expect(within(pastZone as HTMLElement).getByText("이하은")).toBeInTheDocument();
  });

  it.each(["processing", "dispatching"] as const)(
    "labels a %s upcoming job 발송 중 with the info tone",
    (status) => {
      mockData({
        upcoming: [buildUpcomingJob({ status })],
      });

      render(<MessagesPage />);
      goToHistorySection();

      const upcomingZone = getZoneContainer("upcoming") as HTMLElement;
      const badge = upcomingZone.querySelector('[data-slot="status-badge"]');
      expect(badge).not.toBeNull();
      expect(badge).toHaveTextContent("발송 중");
      expect(badge).toHaveClass("bg-status-info");
    },
  );

  it("filters to only the matching zone when a status tab is selected", () => {
    mockData({
      upcoming: [buildUpcomingJob()],
      history: [buildHistoryRecord()],
    });

    render(<MessagesPage />);
    goToHistorySection();

    // "예정" tab: only zone 1 shows.
    fireEvent.click(screen.getByRole("button", { name: "예정" }));
    expect(getZoneContainer("upcoming")).not.toBeNull();
    expect(getZoneContainer("past")).toBeNull();

    // "발송 성공" tab: only the matching zone-2 rows show.
    fireEvent.click(screen.getByRole("button", { name: "발송 성공" }));
    expect(getZoneContainer("upcoming")).toBeNull();
    expect(getZoneContainer("past")).not.toBeNull();
  });

  it("does not empty the upcoming zone when the date filter excludes every past record", () => {
    mockData({
      upcoming: [buildUpcomingJob({ scheduledFor: "2026-08-20T01:00:00.000Z" })],
      history: [buildHistoryRecord({ lastAttemptAt: "2026-07-20T00:00:00.000Z" })],
    });

    render(<MessagesPage />);
    goToHistorySection();

    // Restrict to the last day — the history record (10+ days old) drops out,
    // the upcoming job (future) must not be affected by this control at all.
    fireEvent.click(screen.getByRole("button", { name: "1일전" }));

    const upcomingZone = getZoneContainer("upcoming");
    expect(upcomingZone).not.toBeNull();
    expect(within(upcomingZone as HTMLElement).getByText("김서연")).toBeInTheDocument();

    // The past zone is merely empty (filtered down to zero rows), not hidden
    // by the tab filter, so it still renders its label and a settled "0" count.
    const pastZone = getZoneContainer("past");
    expect(pastZone).not.toBeNull();
    expect(getCountNode("desktop_messages_sections_split-layout_list-panel-3_zone-past_count")?.textContent).toBe("0");
    expect(within(pastZone as HTMLElement).queryByText("이하은")).not.toBeInTheDocument();
  });

  it("shows the cancel reason inline on a canceled row", () => {
    mockData({
      history: [
        buildHistoryRecord({
          id: 202,
          status: "canceled",
          errorMessage: "고객 요청으로 취소됨",
          recipientName: "취소고객",
        }),
      ],
    });

    render(<MessagesPage />);
    goToHistorySection();

    expect(screen.getByText("사유: 고객 요청으로 취소됨", { exact: false })).toBeInTheDocument();
  });

  it("does not render a cancel button for a manual scheduled row, but does for a real trigger job", () => {
    mockData({
      upcoming: [buildUpcomingJob(), buildManualJob()],
    });

    render(<MessagesPage />);
    goToHistorySection();

    fireEvent.click(screen.getByText("박지민"));
    // Scoped to the detail panel: the "취소" status tab now reads "발송 취소"
    // too (see MESSAGE_RECORD_STATUS_FILTER_LABELS), so an unscoped query
    // would match that tab even when the detail panel has no cancel button.
    expect(
      within(getDetailPanel() as HTMLElement).queryByRole("button", { name: "발송 취소" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("김서연"));
    expect(
      within(getDetailPanel() as HTMLElement).getByRole("button", { name: "발송 취소" }),
    ).toBeInTheDocument();
  });

  it("extends the parent _body data-component path through the scheduled message body down to its field", () => {
    mockData({
      upcoming: [buildUpcomingJob({ payload: { ...buildUpcomingJob().payload, messageBody: "예약 본문입니다." } as never })],
    });

    render(<MessagesPage />);
    goToHistorySection();

    fireEvent.click(screen.getByText("김서연"));
    fireEvent.click(within(getDetailPanel() as HTMLElement).getByRole("tab", { name: "메시지 내용" }));

    const parentPath =
      "desktop_messages_sections_upcoming-detail-message_body_generated-msg-detail-content-body";
    const card = document.querySelector(`[data-component="${parentPath}"]`) as HTMLElement;
    expect(card).not.toBeNull();

    const body = card.querySelector('[data-slot="scheduled-message-body"]') as HTMLElement;
    expect(body).not.toBeNull();
    expect(body).toHaveAttribute("data-component", `${parentPath}_message-body`);

    const field = within(body).getByLabelText("메시지 내용");
    expect(field).toHaveAttribute("data-component", `${parentPath}_message-body_field`);
    expect(field).toHaveValue("예약 본문입니다.");
  });

  it.each([
    { label: "plain branch user", user: { id: "user-2", role: "user", branchRole: "user" }, visible: false },
    { label: "branch manager", user: { id: "manager-2", role: "user", branchRole: "manager" }, visible: true },
  ])("shows cancel and retry only to users who can manage the branch ($label)", ({ user, visible }) => {
    // POST /message-trigger-jobs/:id/cancel and /message-logs/:id/retry require
    // BranchManagerGuard, so a plain branch user must not be offered them.
    mockAuthUser(user);
    mockData({
      upcoming: [buildUpcomingJob()],
      history: [buildHistoryRecord({ status: "failed" })],
    });

    render(<MessagesPage />);
    goToHistorySection();

    fireEvent.click(screen.getByText("김서연"));
    const cancel = within(getDetailPanel() as HTMLElement).queryByRole("button", { name: "발송 취소" });
    if (visible) expect(cancel).toBeInTheDocument();
    else expect(cancel).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("이하은"));
    const retry = document.querySelector('[data-component$="_detail-retry"]');
    if (visible) expect(retry).toBeInTheDocument();
    else expect(retry).not.toBeInTheDocument();
  });

  it("cancels an upcoming send after confirmation, shows exactly one success notification, and the row moves zones on refetch", async () => {
    mockData({
      upcoming: [buildUpcomingJob()],
      history: [],
    });

    const { rerender } = render(<MessagesPage />);
    goToHistorySection();

    fireEvent.click(screen.getByText("김서연"));
    fireEvent.click(within(getDetailPanel() as HTMLElement).getByRole("button", { name: "발송 취소" }));

    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("예정된 발송을 취소할까요?")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "발송 취소" }));

    await waitFor(() => expect(mockCancelMutateAsync).toHaveBeenCalledWith("job-1"));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ variant: "success", description: "예정된 발송을 취소했습니다." }),
      ),
    );
    expect(mockToast).toHaveBeenCalledTimes(1);

    // Simulate the post-invalidation refetch on the SAME mounted instance (a
    // fresh render() would mount a second, independent tree instead of
    // reflecting the query update): the job is no longer upcoming and now
    // shows up as a canceled history row instead.
    mockData({
      upcoming: [],
      history: [
        buildHistoryRecord({
          id: "job:job-1",
          status: "canceled",
          errorMessage: "사용자 취소",
          recipientName: "김서연",
        }),
      ],
    });
    rerender(<MessagesPage />);

    // The upcoming zone is now merely empty (the job moved to history), not
    // hidden by the tab filter, so it still renders with a settled "0" count.
    const upcomingZone = getZoneContainer("upcoming");
    expect(upcomingZone).not.toBeNull();
    expect(getCountNode("desktop_messages_sections_split-layout_list-panel-3_zone-upcoming_count")?.textContent).toBe("0");
    expect(within(upcomingZone as HTMLElement).queryByText("김서연")).not.toBeInTheDocument();

    const pastZone = getZoneContainer("past");
    expect(pastZone).not.toBeNull();
    expect(within(pastZone as HTMLElement).getByText("김서연")).toBeInTheDocument();
  });

  it("shows exactly one failure notification and closes the dialog when the cancel request is rejected", async () => {
    mockCancelMutateAsync.mockRejectedValue(new Error("이미 발송되었거나 취소할 수 없는 상태예요."));
    mockData({
      upcoming: [buildUpcomingJob()],
    });

    render(<MessagesPage />);
    goToHistorySection();

    fireEvent.click(screen.getByText("김서연"));
    fireEvent.click(within(getDetailPanel() as HTMLElement).getByRole("button", { name: "발송 취소" }));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "발송 취소" }));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ variant: "destructive", description: "이미 발송되었거나 취소할 수 없는 상태예요." }),
      ),
    );
    expect(mockToast).toHaveBeenCalledTimes(1);

    // A rejected cancel (e.g. backend 409: already sent/processing/canceled)
    // must not trap the user behind a confirm button that can only 409 again —
    // the failure toast above is the feedback, so the dialog closes too.
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("matches recipient-type words in both zones without emptying either one", () => {
    mockData({
      upcoming: [
        buildUpcomingJob({
          id: "job-employee",
          recipientType: "PRIMARY_EMPLOYEE",
          payload: {
            employeeId: 9,
            employeeName: "김담당",
            memberId: "member-9",
            recipientName: "김담당",
            recipientPhone: "010-9999-0000",
            templateVariables: {},
          },
        }),
      ],
      history: [
        buildHistoryRecord({
          id: 303,
          recipientType: "PRIMARY_EMPLOYEE",
          recipientName: "이담당",
        }),
      ],
    });

    render(<MessagesPage />);
    goToHistorySection();

    fireEvent.change(screen.getByLabelText("검색어"), { target: { value: "제공인력" } });

    const upcomingZone = getZoneContainer("upcoming");
    const pastZone = getZoneContainer("past");
    expect(upcomingZone).not.toBeNull();
    expect(pastZone).not.toBeNull();
    expect(within(upcomingZone as HTMLElement).getByText("김담당")).toBeInTheDocument();
    expect(within(pastZone as HTMLElement).getByText("이담당")).toBeInTheDocument();
  });

  it("does not replace an employee recipient with the related client name", () => {
    mockUseAllClients.mockReturnValue({
      data: [{ id: 2, name: "이보배", phone: "010-5555-6666" }],
      isLoading: false,
    });
    mockData({
      history: [
        buildHistoryRecord({
          templateKey: "SERVICE_RECORD_LINK",
          recipientType: "PRIMARY_EMPLOYEE",
          recipientName: "고원경",
          clientName: "이보배",
          employeeName: "고원경",
        }),
      ],
    });

    render(<MessagesPage />);
    goToHistorySection();

    const pastZone = getZoneContainer("past");
    expect(within(pastZone as HTMLElement).getByText("고원경")).toBeInTheDocument();
    expect(within(pastZone as HTMLElement).queryByText("이보배")).not.toBeInTheDocument();
  });

  it("gates the merged history section behind sender approval, matching its sibling sections", () => {
    mockData({
      upcoming: [buildUpcomingJob()],
    });

    const { rerender } = render(<MessagesPage />);
    goToHistorySection();

    expect(screen.getByText("김서연")).toBeInTheDocument();

    // Approval is revoked while already on the history tab (e.g. a background
    // refetch flips isApproved false) — activeSection stays "history" since
    // nothing resets it on its own, so this exercises the render-level gate
    // itself rather than the nav item's disabled flag, which only blocks
    // future navigation.
    mockUseMessageSenderApproval.mockReturnValue({
      data: {
        approvalStatus: "pending",
        isApproved: false,
        canRequest: true,
        requestedAt: "2026-01-01T00:00:00.000Z",
        approvedAt: null,
      },
      isLoading: false,
    });
    rerender(<MessagesPage />);

    expect(screen.queryByText("김서연")).not.toBeInTheDocument();
    expect(screen.getByTestId("approval-gate-blocked")).toHaveAttribute(
      "data-component",
      "desktop_messages_sections_section-content_history-section_approval-gate",
    );
  });

  it("keeps branch template editing available to nonowners while sending remains approval-gated", () => {
    mockAuthUser({ id: "manager-1", role: "user", branchRole: "manager" });
    mockUseMessageSenderApproval.mockReturnValue({
      data: {
        approvalStatus: "pending",
        isApproved: false,
        canRequest: true,
        requestedAt: "2026-01-01T00:00:00.000Z",
        approvedAt: null,
      },
      isLoading: false,
    });
    const template = buildSystemTemplate({
      templateKey: "SERVICE_INFO",
      name: "서비스 안내",
      content: "지점 기본 본문",
    });
    mockUseSystemTemplates.mockReturnValue({ data: [template], isLoading: false, isError: false });
    mockUseSystemTemplate.mockReturnValue({ data: template, isLoading: false, isError: false });

    render(<MessagesPage />);
    fireEvent.click(screen.getAllByRole("button", { name: "템플릿" })[0]);
    fireEvent.click(screen.getByText("서비스 안내"));

    expect(readContent()).toBe(
      "지점 기본 본문",
    );
    expect(screen.getByText(/지점의 모든 템플릿이 현재 기본값으로 고정됩니다/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "즉시 발송" })).not.toBeInTheDocument();
  });

  it("skeletons the whole panel while the upcoming query is still loading, even with a cached history record", () => {
    mockData({
      history: [buildHistoryRecord()],
      upcomingLoading: true,
    });

    render(<MessagesPage />);
    goToHistorySection();

    const upcomingZone = getZoneContainer("upcoming");
    const pastZone = getZoneContainer("past");
    expect(upcomingZone).not.toBeNull();
    expect(pastZone).not.toBeNull();

    // The history query already settled with a cached record, but the past
    // list must still show only skeleton slots while the upcoming query
    // (isPanelLoading) is in flight — never the real cached row. Assert on the
    // list slots themselves: the zone's count pill is also a skeleton, so a
    // zone-level skeleton query would pass even if real rows rendered.
    const pastSlots = (pastZone as HTMLElement).querySelectorAll(
      '[data-component="desktop_messages_sections_split-layout_list-panel-3_history-list_item"]',
    );
    expect(pastSlots).toHaveLength(4);
    pastSlots.forEach((slot) => {
      expect(slot.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    });
    expect(within(pastZone as HTMLElement).queryByText("이하은")).not.toBeInTheDocument();

    for (const dataComponent of [
      "desktop_messages_sections_split-layout_list-panel-3_zone-upcoming_count",
      "desktop_messages_sections_split-layout_list-panel-3_zone-past_count",
      "desktop_messages_sections_history-list-count",
    ]) {
      const node = getCountNode(dataComponent);
      expect(node).not.toBeNull();
      expect(node).toHaveAttribute("data-slot", "skeleton");
      expect(node?.textContent ?? "").not.toMatch(/\d/);
    }
  });

  it("skeletons the upcoming zone while the history query is still loading, even with a settled upcoming job", () => {
    mockData({
      upcoming: [buildUpcomingJob()],
      historyLoading: true,
    });

    render(<MessagesPage />);
    goToHistorySection();

    const upcomingZone = getZoneContainer("upcoming");
    expect(upcomingZone).not.toBeNull();
    const upcomingSlots = (upcomingZone as HTMLElement).querySelectorAll(
      '[data-component="desktop_messages_sections_split-layout_list-panel-3_upcoming-list_item"]',
    );
    expect(upcomingSlots).toHaveLength(3);
    upcomingSlots.forEach((slot) => {
      expect(slot.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    });
    expect(within(upcomingZone as HTMLElement).queryByText("김서연")).not.toBeInTheDocument();
  });

  it("settles the upcoming zone at a zero count next to a real past count once both queries resolve", () => {
    mockData({
      history: [buildHistoryRecord()],
    });

    render(<MessagesPage />);
    goToHistorySection();

    const upcomingZone = getZoneContainer("upcoming");
    expect(upcomingZone).not.toBeNull();
    expect(within(upcomingZone as HTMLElement).getByText("예정")).toBeInTheDocument();
    expect(
      getCountNode("desktop_messages_sections_split-layout_list-panel-3_zone-upcoming_count")?.textContent,
    ).toBe("0");
    expect(
      (upcomingZone as HTMLElement).querySelectorAll(
        '[data-component="desktop_messages_sections_split-layout_list-panel-3_upcoming-list_item"]',
      ).length,
    ).toBe(0);

    expect(
      getCountNode("desktop_messages_sections_split-layout_list-panel-3_zone-past_count")?.textContent,
    ).toBe("1");
    expect(screen.getByText("1건")).toBeInTheDocument();
  });

  it("hides both zones and shows the shared empty state once both queries settle with zero items", () => {
    mockData();

    render(<MessagesPage />);
    goToHistorySection();

    expect(getZoneContainer("upcoming")).toBeNull();
    expect(getZoneContainer("past")).toBeNull();
    expect(screen.getByText("표시할 메시지가 없습니다.")).toBeInTheDocument();
  });
});

describe("messages page — ?section= deep link", () => {
  function startPendingTriggerLink() {
    mockSearchParams = new URLSearchParams("section=triggers");
    mockUseGetAuthUser.mockReturnValue({
      data: undefined,
      isPending: true,
      isLoading: true,
      isFetching: true,
      isError: false,
    });
    return render(<MessagesPage />);
  }

  it.each(["manager", "user"])(
    "shows the trigger loading panels while the role is pending, then settles for a branch %s",
    (branchRole) => {
      const { container, rerender } = startPendingTriggerLink();
      const triggerSection = '[data-slot="trigger-rules-section"]';
      const sendSection = '[data-component="desktop_messages_sections_section-content_send-section"]';
      const pending = container.querySelector<HTMLElement>(triggerSection)!;
      expect(pending).toBeInTheDocument();
      expect(container.querySelector(sendSection)).not.toBeInTheDocument();
      expect(pending.querySelector('[data-source-component="ListPanel"]')).toBeInTheDocument();
      expect(pending.querySelector('[data-source-component="DetailPanel"]')).toBeInTheDocument();
      expect(pending.querySelector('[data-slot="animated-slot-list-item"][data-state="loading"]')).toBeInTheDocument();
      expect(within(pending).getByText("자동 발송")).toBeInTheDocument();
      expect(within(pending).getByRole("button", { name: "활성화" })).toBeDisabled();
      expect(within(pending).getByText("메시지 발송 시점, 수신자, 메시지 템플릿을 설정해서 자동 전송을 설정할 수 있어요.")).toBeInTheDocument();
      expect(within(pending).getByRole("tab", { name: "규칙 설정" })).toHaveAttribute("aria-disabled", "true");
      expect(within(pending).getByRole("button", { name: "저장" })).toBeDisabled();
      expect(mockTriggerRulesManager).not.toHaveBeenCalled();

      mockAuthUser({ id: "user-1", role: "user", branchRole });
      rerender(<MessagesPage />);

      if (branchRole === "manager") {
        expect(mockTriggerRulesManager).toHaveBeenCalled();
        expect(container.querySelector(sendSection)).not.toBeInTheDocument();
      } else {
        expect(mockTriggerRulesManager).not.toHaveBeenCalled();
        expect(container.querySelector(triggerSection)).not.toBeInTheDocument();
        expect(container.querySelector(sendSection)).toBeInTheDocument();
      }
    },
  );

  it("lets an explicit nav selection override a pending trigger link", () => {
    const { container, rerender } = startPendingTriggerLink();
    goToHistorySection();

    mockAuthUser({ id: "user-1", role: "user", branchRole: "manager" });
    rerender(<MessagesPage />);

    expect(container.querySelector('[data-component="desktop_messages_sections_section-content_history-section"]')).toBeInTheDocument();
    expect(mockTriggerRulesManager).not.toHaveBeenCalled();
  });

  it("shows the send fallback when approval is denied before the role loads", () => {
    mockUseMessageSenderApproval.mockReturnValue({
      data: { isApproved: false },
      isLoading: false,
    });

    const { container } = startPendingTriggerLink();

    expect(container.querySelector('[data-slot="trigger-rules-section"]')).not.toBeInTheDocument();
    expect(screen.getByTestId("approval-gate-blocked")).toHaveAttribute(
      "data-component", "desktop_messages_sections_section-content_templates-section_approval-gate",
    );
    expect(mockTriggerRulesManager).not.toHaveBeenCalled();
  });

  it("opens the requested section on arrival", async () => {
    mockSearchParams = new URLSearchParams("section=history");
    mockData({ history: [] });
    render(<MessagesPage />);

    await waitFor(() => {
      expect(document.querySelector('[data-component="desktop_messages_sections_section-content_history-section"]')).not.toBeNull();
    });
  });

  it.each(["settings", "triggers"] as const)(
    "follows a link to ?section=%s from the history section the viewer reached via the nav",
    async (value) => {
      mockData({ history: [] });
      const { rerender } = render(<MessagesPage />);
      goToHistorySection();
      expect(document.querySelector('[data-component="desktop_messages_sections_section-content_history-section"]')).not.toBeNull();

      mockSearchParams = new URLSearchParams(`section=${value}`);
      rerender(<MessagesPage />);

      await waitFor(() => {
        expect(document.querySelector(`[data-component="desktop_messages_sections_section-content_${value}-section"]`)).not.toBeNull();
      });
      expect(document.querySelector('[data-component="desktop_messages_sections_section-content_history-section"]')).toBeNull();
    },
  );

  it("writes the nav pick into ?section= with a null history state so Next's router syncs useSearchParams", () => {
    const replaceState = jest.spyOn(window.history, "replaceState");
    try {
      mockData({ history: [] });
      render(<MessagesPage />);
      goToHistorySection();

      expect(replaceState).toHaveBeenCalled();
      const [state, , url] = replaceState.mock.calls[replaceState.mock.calls.length - 1];
      expect(state).toBeNull();
      expect(new URL(String(url)).searchParams.get("section")).toBe("history");
    } finally {
      replaceState.mockRestore();
    }
  });

  it("stays on the default section for a section the viewer cannot open or that does not exist", async () => {
    mockAuthUser({ id: "user-2", role: "user", branchRole: "user" });
    for (const value of ["triggers", "nope", "scheduled"]) {
      mockSearchParams = new URLSearchParams(`section=${value}`);
      const { unmount } = render(<MessagesPage />);
      await act(async () => {});
      expect(document.querySelector('[data-component="desktop_messages_sections_section-content_send-section"]')).not.toBeNull();
      unmount();
    }
  });
});

describe("messages page — 추가 정보 필요 job 재발송 (BJJ-444)", () => {
  const jobUuid = "6f0c7a52-6d41-4c63-9d0e-3a5b8a5f2b11";

  function buildNeedsSetupJobRow(overrides: Partial<MessageLogRecord> = {}): MessageLogRecord {
    return buildHistoryRecord({
      id: `job:${jobUuid}` as unknown as number,
      provider: "message_job",
      triggerJobId: jobUuid,
      status: "needs_setup",
      errorMessage: "수신자 연락처가 필요합니다.",
      recipientName: "설정고객",
      ...overrides,
    });
  }

  function openNeedsSetupRow() {
    mockData({ history: [buildNeedsSetupJobRow()] });
    render(<MessagesPage />);
    goToHistorySection();
    fireEvent.click(screen.getByText("설정고객"));
  }

  function getRetryButton() {
    return document.querySelector('[data-component$="_detail-retry"]') as HTMLButtonElement | null;
  }

  it("shows the 추가 필요 정보 row for a needs_setup job row", () => {
    openNeedsSetupRow();

    expect(screen.getByText("추가 필요 정보")).toBeInTheDocument();
    expect(within(getDetailPanel() as HTMLElement).getByText("수신자 연락처가 필요합니다.")).toBeInTheDocument();
  });

  it("offers no 재발송 button to a user who cannot manage the branch", () => {
    mockAuthUser({ id: "user-2", role: "user", branchRole: "user" });
    openNeedsSetupRow();

    expect(getRetryButton()).not.toBeInTheDocument();
    expect(mockResendMutateAsync).not.toHaveBeenCalled();
  });

  it("offers no 재발송 button for a needs_setup log row that is not a trigger job row", () => {
    mockData({
      history: [
        buildHistoryRecord({ id: 303, status: "needs_setup", errorMessage: "사유", recipientName: "로그고객" }),
      ],
    });
    render(<MessagesPage />);
    goToHistorySection();
    fireEvent.click(screen.getByText("로그고객"));

    expect(getRetryButton()).not.toBeInTheDocument();
  });

  it("resends once with the bare job uuid and never calls the failed-log retry", async () => {
    openNeedsSetupRow();

    const button = getRetryButton();
    expect(button).toBeInTheDocument();
    fireEvent.click(button as HTMLButtonElement);

    await waitFor(() => expect(mockResendMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockResendMutateAsync).toHaveBeenCalledWith(jobUuid);
    expect(mockRetryMutateAsync).not.toHaveBeenCalled();
  });

  it.each([
    { level: "rule", title: "자동화 규칙이 꺼져 있어요", linkName: "규칙 보기 →", href: "/messages?section=triggers" },
    { level: "recipient", title: "자동 문자가 꺼져 있어요", linkName: "고객 정보에서 켜기 →", href: "/clients?id=10" },
    { level: "branch", title: "지점 자동 전송이 꺼져 있어요", linkName: "자동화 설정 열기 →", href: "/messages?section=settings" },
  ] as const)(
    "disables the 재발송 button and explains the $level block in a hover card with a link; never resends",
    async ({ level, title, linkName, href }) => {
      mockData({
        history: [buildNeedsSetupJobRow({
          resendBlockedBy: level,
          ...(level === "recipient" ? { resendBlockedRecipient: { kind: "client", id: 10 } } : {}),
        })],
      });
      render(<MessagesPage />);
      goToHistorySection();
      fireEvent.click(screen.getByText("설정고객"));

      const button = getRetryButton();
      expect(button).toBeDisabled();
      expect(screen.queryByText(title)).not.toBeInTheDocument();

      fireEvent.click(button as HTMLButtonElement);
      expect(mockResendMutateAsync).not.toHaveBeenCalled();
      expect(mockRetryMutateAsync).not.toHaveBeenCalled();

      fireEvent.focus((button as HTMLButtonElement).closest('[data-slot="hover-card-trigger"]') as HTMLElement);
      expect(await screen.findByText(title)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: linkName })).toHaveAttribute("href", href);
    },
  );

  it.each([
    { role: "user", label: "a non-owner", hasLink: false },
    { role: "owner", label: "an owner", hasLink: true },
  ] as const)("links a blocked user recipient to the accounts screen for $label only", async ({ role, hasLink }) => {
    mockAuthUser({ id: "viewer-1", role, branchRole: "manager" });
    mockData({
      history: [buildNeedsSetupJobRow({
        resendBlockedBy: "recipient",
        resendBlockedRecipient: { kind: "user", id: "u-1" },
      })],
    });
    render(<MessagesPage />);
    goToHistorySection();
    fireEvent.click(screen.getByText("설정고객"));

    const trigger = getRetryButton()?.closest('[data-slot="hover-card-trigger"]') as HTMLElement;
    fireEvent.focus(trigger);
    expect(await screen.findByText("자동 문자가 꺼져 있어요")).toBeInTheDocument();
    const link = screen.queryByRole("link", { name: "계정 관리에서 켜기 →" });
    if (hasLink) {
      expect(link).toHaveAttribute("href", "/system-admin?section=accounts");
    } else {
      expect(link).toBeNull();
    }
  });

  it("keeps the 재발송 button enabled, without a hover card, when the safeguard would pass", () => {
    mockData({ history: [buildNeedsSetupJobRow({ resendBlockedBy: null })] });
    render(<MessagesPage />);
    goToHistorySection();
    fireEvent.click(screen.getByText("설정고객"));

    expect(getRetryButton()).toBeEnabled();
    expect(getRetryButton()?.closest('[data-slot="hover-card-trigger"]')).toBeNull();
  });

  it.each([
    {
      label: "sent",
      response: { id: jobUuid, status: "sent", reason: null },
      variant: "success",
      description: MESSAGE_JOB_RESEND_COPY.success,
    },
    {
      label: "needs_setup",
      response: { id: jobUuid, status: "needs_setup", reason: "수신자 연락처가 필요합니다." },
      variant: "destructive",
      description: MESSAGE_JOB_RESEND_COPY.stillNeedsSetup,
    },
    {
      label: "canceled without a reason",
      response: { id: jobUuid, status: "canceled", reason: null },
      variant: "destructive",
      description: MESSAGE_JOB_RESEND_COPY.notSent,
    },
    {
      label: "canceled with a reason",
      response: { id: jobUuid, status: "canceled", reason: "고객 상태가 대상이 아닙니다." },
      variant: "destructive",
      description: `${MESSAGE_JOB_RESEND_COPY.notSent} 고객 상태가 대상이 아닙니다.`,
    },
    {
      label: "failed",
      response: { id: jobUuid, status: "failed", reason: "발송 오류" },
      variant: "destructive",
      description: MESSAGE_JOB_RESEND_COPY.failure,
    },
  ])("shows the right copy when the resend answers $label", async ({ response, variant, description }) => {
    mockResendMutateAsync.mockResolvedValue(response);
    openNeedsSetupRow();

    fireEvent.click(getRetryButton() as HTMLButtonElement);

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ variant, description }));
  });

  it("shows the conflict copy when the resend is rejected with a real 409 problem", async () => {
    const problem = createProblemDetails({ code: "REQUEST_CONFLICT", requestId: "req-resend-1" });
    mockResendMutateAsync.mockRejectedValue(
      new AxiosError("Conflict", "ERR_BAD_REQUEST", undefined, undefined, {
        status: 409,
        statusText: "Conflict",
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: problem,
      }),
    );
    openNeedsSetupRow();

    fireEvent.click(getRetryButton() as HTMLButtonElement);

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "destructive", description: MESSAGE_JOB_RESEND_COPY.conflict }),
    );
  });

  it("shows the failure copy when the resend is rejected without a problem body", async () => {
    mockResendMutateAsync.mockRejectedValue(new Error("network down"));
    openNeedsSetupRow();

    fireEvent.click(getRetryButton() as HTMLButtonElement);

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "destructive", description: MESSAGE_JOB_RESEND_COPY.failure }),
    );
  });

  it("labels the button 재발송 중 while the resend is pending", () => {
    mockedUseResendMessageTriggerJob.mockReturnValue({
      mutateAsync: mockResendMutateAsync,
      isPending: true,
    } as unknown as ReturnType<typeof useResendMessageTriggerJob>);
    openNeedsSetupRow();

    expect(getRetryButton()).toHaveTextContent(MESSAGE_JOB_RESEND_COPY.pending);
    expect(getRetryButton()).toBeDisabled();
  });

  it("still retries a failed log through the old API", async () => {
    mockData({ history: [buildHistoryRecord({ status: "failed", resentByLogId: null, retryBlockedByLogId: null, errorMessage: "발송 오류" })] });
    render(<MessagesPage />);
    goToHistorySection();
    const avatar = document.querySelector('[data-component="desktop_messages_sections_history-list-item-icon"]');
    expect(avatar).toHaveClass("bg-[hsl(355,40%,94%)]");
    expect(avatar?.querySelector(".lucide-message-circle")).toBeInTheDocument();
    fireEvent.click(screen.getByText("이하은"));

    expect(screen.queryByText("추가 필요 정보")).not.toBeInTheDocument();
    expect(getRetryButton()).toBeEnabled();
    fireEvent.click(getRetryButton() as HTMLButtonElement);

    await waitFor(() => expect(mockRetryMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockRetryMutateAsync).toHaveBeenCalledWith(101);
    expect(mockResendMutateAsync).not.toHaveBeenCalled();
  });

  it.each([
    { draft: "an outdated draft", variables: { supersededTriggerJobId: jobUuid }, retryButtons: 0 },
    { draft: "a current draft", variables: {} as Record<string, string>, retryButtons: 1 },
  ])("shows $retryButtons retry button(s) for the failed log of $draft", ({ variables, retryButtons }) => {
    mockData({ history: [buildHistoryRecord({ status: "failed", variables, errorMessage: "발송 오류" })] });
    render(<MessagesPage />);
    goToHistorySection();
    fireEvent.click(screen.getByText("이하은"));

    expect(within(getDetailPanel() as HTMLElement).getByText("발송 실패")).toBeInTheDocument();
    expect(document.querySelectorAll('[data-component$="_detail-retry"]')).toHaveLength(retryButtons);
  });

  it("keeps failed badges and disables retry for a blocked but not resent log", () => {
    mockData({ history: [buildHistoryRecord({ status: "failed", resentByLogId: null, retryBlockedByLogId: 102, errorMessage: "발송 오류" })] });
    render(<MessagesPage />);
    goToHistorySection();
    const avatar = document.querySelector('[data-component="desktop_messages_sections_history-list-item-icon"]');
    expect(avatar).toHaveClass("bg-[hsl(355,40%,94%)]");
    expect(avatar?.querySelector(".lucide-message-circle")).toBeInTheDocument();
    fireEvent.click(screen.getByText("이하은"));

    expect(screen.queryByText("재발송됨")).not.toBeInTheDocument();
    const badges = screen.getAllByText("발송 실패").filter(element => element.dataset.slot === "status-badge");
    expect(badges).toHaveLength(2);
    badges.forEach(badge => expect(badge).not.toHaveClass("bg-status-success"));
    expect(getRetryButton()).toBeDisabled();
    fireEvent.click(getRetryButton() as HTMLButtonElement);
    expect(mockRetryMutateAsync).not.toHaveBeenCalled();
    expect(mockResendMutateAsync).not.toHaveBeenCalled();
  });

  it("replaces failed list and detail badges with 재발송됨 and disables retry", () => {
    mockData({ history: [buildHistoryRecord({ status: "failed", resentByLogId: 102, errorMessage: "발송 오류" })] });
    render(<MessagesPage />);
    goToHistorySection();
    const avatar = document.querySelector('[data-component="desktop_messages_sections_history-list-item-icon"]');
    expect(avatar).toHaveClass("bg-[hsl(137,60%,94%)]", "text-v3-green");
    expect(avatar?.querySelector(".lucide-circle-check")).toBeInTheDocument();
    expect(avatar?.querySelector(".lucide-message-circle")).toBeNull();
    fireEvent.click(screen.getByText("이하은"));

    expect(screen.getAllByText("재발송됨")).toHaveLength(2);
    screen.getAllByText("재발송됨").forEach(badge => expect(badge).toHaveClass("bg-status-success"));
    expect(within(getDetailPanel() as HTMLElement).queryByText("발송 실패")).not.toBeInTheDocument();
    expect(getRetryButton()).toBeDisabled();
    fireEvent.click(getRetryButton() as HTMLButtonElement);
    expect(mockRetryMutateAsync).not.toHaveBeenCalled();
    expect(mockResendMutateAsync).not.toHaveBeenCalled();
  });
});
