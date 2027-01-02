import { randomUUID } from "node:crypto";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import {
  formatMessageDateTimeCompact,
  MESSAGE_JOB_RESEND_COPY,
  MESSAGE_RECEIPT_RECOVERY_REFUSED_REASON,
} from "@babyjamjam/shared";
import type { ServiceRecordOverview } from "@babyjamjam/shared/types/service-record";
import { AxiosError, AxiosHeaders } from "axios";
import { CONTRACT_VOID_COPY } from "@babyjamjam/shared/constants/eformsign-doc-status";
import { eformsignApi } from "@/services/api";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import { toast } from "@/hooks/use-toast";
import { fetchClientServiceRecords, resetServiceRecordLink } from "@/hooks/useServiceRecords";

import {
  ClientDetailContent,
  type ClientNotificationLogRecord,
  type DetailTabId,
} from "../client-detail";
import type { Client } from "@/lib/client/types";
import type { EformsignDocument } from "@/lib/eformsign/types";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/use-back-closes-layer");

const backLayers = { message: 1, retry: 2, void: 3, reset: 5, resetResult: 6, receipt: 7 } as const;
const backLayer = (layer: keyof typeof backLayers) =>
  jest.mocked(useBackClosesLayer).mock.calls.slice(-8)[backLayers[layer]];

const mockRetryHistory = jest.fn();
const mockResendJob = jest.fn();
const mockUseResendJob = jest.fn<{ mutateAsync: typeof mockResendJob; isPending: boolean }, [clientId?: unknown]>(() => ({ mutateAsync: mockResendJob, isPending: false }));
const mockUseRetryHistory = jest.fn<{ mutateAsync: typeof mockRetryHistory; isPending: boolean }, [clientId?: unknown]>(() => ({ mutateAsync: mockRetryHistory, isPending: false }));
let mockMessageBranchRole = "manager";
let mockMessageRole = "user";
let mockReceiptPending = false;
jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
  useRetryMessageHistory: (...args: unknown[]) => mockUseRetryHistory(...args),
  useResendMessageTriggerJob: (...args: unknown[]) => mockUseResendJob(...args),
}));

describe("client message lookup detail labels", () => {
  it.each(["checking", "exhausted"])("renders %s in detail without changing the list label", async historyLookup => {
    const row: ClientNotificationLogRecord = {
      id: 901, provider: "aligo_sms", templateKey: "service_record_link_sms", status: "failed",
      receiver: "01012345678", messageBody: "내용", variables: { historyLookup },
      recipientName: null, clientId: null, errorMessage: null, ruleName: null,
      createdAt: "2026-10-12T00:00:00Z",
    };
    render(<ClientDetailContent data-component="mobile_clients_detail-sheet_stack_detail-page_content"
      client={client} contractDocument={null} activeTab="message" notificationLogs={[row]}
      onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()} onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} />);
    const button = screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ });
    expect(button).toHaveTextContent("발송 실패");
    await userEvent.setup().click(button);
    expect(screen.getByText(historyLookup === "checking" ? "확인 중" : "확인 필요")).toBeInTheDocument();
  });
});

describe("customer message retry", () => {
  const originalResizeObserver = global.ResizeObserver;
  beforeAll(() => {
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterAll(() => { global.ResizeObserver = originalResizeObserver; });
  const row: ClientNotificationLogRecord = {
    id: 901, provider: "aligo_sms", templateKey: "service_record_link_sms", status: "failed",
    receiver: "01012345678", messageBody: "내용", recipientName: "고객", clientId: 7,
    errorMessage: null, ruleName: null, createdAt: "2026-10-12T00:00:00Z", variables: {},
  };
  beforeEach(() => {
    mockMessageBranchRole = "manager";
    mockMessageRole = "user";
    mockRetryHistory.mockReset().mockResolvedValue({ status: "sent" });
    mockResendJob.mockReset().mockResolvedValue({ status: "sent" });
    mockUseRetryHistory.mockReturnValue({ mutateAsync: mockRetryHistory, isPending: false });
  });
  afterEach(() => { mockMessageBranchRole = "manager"; mockMessageRole = "user"; });
  async function openRecord(status = "failed", overrides: Partial<ClientNotificationLogRecord> = {}) {
    render(<ClientDetailContent data-component="mobile_clients_detail-sheet_content"
      client={client} activeTab="message" notificationLogs={[{ ...row, status, ...overrides }]}
      onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()} onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ }));
  }
  it("closes the message detail on Back while keeping the detail tabs", async () => {
    const detail = (logs: ClientNotificationLogRecord[]) => (
      <ClientDetailContent data-component="mobile_clients_detail-sheet_content"
        client={client} activeTab="message" notificationLogs={logs}
        onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()}
        onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} />
    );
    render(detail([row]));
    expect(backLayer("message")).toEqual([false, expect.any(Function)]);
    await userEvent.setup().click(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ }));
    expect(backLayer("message")).toEqual([true, expect.any(Function)]);
    expect(screen.getByText("내용")).toBeVisible();

    act(() => backLayer("message")[1]());
    expect(backLayer("message")[0]).toBe(false);
    expect(screen.queryByText("내용")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ })).toBeVisible();
    expect(screen.getByRole("tablist")).toBeVisible();
  });

  it("closes only the retry confirmation and blocks Back while retrying", async () => {
    const detail = () => (
      <ClientDetailContent data-component="mobile_clients_detail-sheet_content"
        client={client} activeTab="message" notificationLogs={[row]}
        onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()}
        onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} />
    );
    const { rerender } = render(detail());
    expect(backLayer("retry")).toEqual([false, expect.any(Function), { closeDisabled: false }]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ }));
    await user.click(screen.getByRole("button", { name: "재발송" }));
    expect(backLayer("retry")).toEqual([true, expect.any(Function), { closeDisabled: false }]);

    mockUseRetryHistory.mockReturnValue({ mutateAsync: mockRetryHistory, isPending: true });
    rerender(detail());
    expect(backLayer("retry")).toEqual([true, expect.any(Function), { closeDisabled: true }]);
    act(() => backLayer("retry")[1]());
    expect(screen.getByRole("dialog", { name: "메시지를 다시 보낼까요?" })).toBeVisible();

    mockUseRetryHistory.mockReturnValue({ mutateAsync: mockRetryHistory, isPending: false });
    rerender(detail());
    act(() => backLayer("retry")[1]());
    expect(backLayer("retry")[0]).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("내용")).toBeVisible();
    expect(backLayer("message")[0]).toBe(true);
  });

  it("confirms before retrying the numeric log id and closes the snapshot", async () => {
    await openRecord("failed", { resentByLogId: null, retryBlockedByLogId: null });
    expect(screen.getByRole("button", { name: "재발송" })).toBeEnabled();
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    expect(mockRetryHistory).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "메시지를 다시 보낼까요?" });
    expect(dialog).toHaveAccessibleDescription("고객 고객에게 같은 메시지로 재발송합니다. 메시지를 다시 보낼까요?");
    expect(screen.getByText("고객 고객에게 같은 메시지로 재발송합니다. 메시지를 다시 보낼까요?")).toHaveClass("text-balance");
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    await waitFor(() => expect(mockRetryHistory).toHaveBeenCalledWith(901));
    expect(mockUseRetryHistory).toHaveBeenCalledWith(client.id);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith({ variant: "success", description: "재발송 요청을 접수했어요" });
  });
  it("keeps the client resend recipient and labels while closing", async () => {
    const original = window.getComputedStyle.bind(window);
    const style = jest.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const computed = original(element);
      if (element.getAttribute("data-component")?.endsWith("_message_retry-modal")) {
        // Radix reads a live animation name in the browser. JSDOM returns a snapshot.
        Object.defineProperty(computed, "animationName", {
          get: () => element.getAttribute("data-state") === "closed" ? "test-exit" : "none",
        });
      }
      return computed;
    });
    try {
      await openRecord("failed", { recipientName: "첫 수신자" });
      fireEvent.click(screen.getByRole("button", { name: "재발송" }));
      const dialog = screen.getByRole("dialog", { name: "메시지를 다시 보낼까요?" });
      const copy = "첫 수신자 고객에게 같은 메시지로 재발송합니다. 메시지를 다시 보낼까요?";
      expect(dialog).toHaveAccessibleDescription(copy);
      fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));

      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute("data-state", "closed");
      const content = within(dialog);
      expect(content.getByText(copy)).toHaveClass("text-balance");
      expect(content.getByText("메시지를 다시 보낼까요?")).toHaveClass("sr-only");
      expect(content.getByText("취소")).toBeInTheDocument();
      expect(content.getByText("재발송")).toBeInTheDocument();
      expect(mockRetryHistory).not.toHaveBeenCalled();
    } finally {
      style.mockRestore();
    }
  });

  it("shows the next client resend recipient and retries the next log after reopening", async () => {
    const next = { ...row, id: 902, ruleName: "다른 발송", recipientName: "다음 수신자" };
    render(<ClientDetailContent data-component="mobile_clients_detail-sheet_content"
      client={client} activeTab="message" notificationLogs={[row, next]}
      onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()} onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ }));
    fireEvent.click(screen.getByRole("button", { name: "재발송" }));
    const first = screen.getByRole("dialog", { name: "메시지를 다시 보낼까요?" });
    expect(first).toHaveAccessibleDescription("고객 고객에게 같은 메시지로 재발송합니다. 메시지를 다시 보낼까요?");
    fireEvent.click(within(first).getByRole("button", { name: "취소" }));

    fireEvent.click(screen.getByRole("button", { name: "목록으로" }));
    fireEvent.click(screen.getByRole("button", { name: /메시지 · 다른 발송/ }));
    fireEvent.click(screen.getByRole("button", { name: "재발송" }));
    const second = screen.getByRole("dialog", { name: "메시지를 다시 보낼까요?" });
    expect(second).toHaveAccessibleDescription("다음 수신자 고객에게 같은 메시지로 재발송합니다. 메시지를 다시 보낼까요?");
    fireEvent.click(within(second).getByRole("button", { name: "재발송" }));
    await waitFor(() => expect(mockRetryHistory).toHaveBeenCalledWith(902));
    expect(mockRetryHistory).toHaveBeenCalledTimes(1);
  });

  it.each(["checking", "exhausted"])("replaces a resent failure badge in list and detail despite %s lookup", async historyLookup => {
    const user = userEvent.setup();
    render(<ClientDetailContent data-component="mobile_clients_detail-sheet_content"
      client={client} activeTab="message" notificationLogs={[{ ...row, resentByLogId: "902", variables: { historyLookup }, errorMessage: "발신번호 오류" }]}
      onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()} onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} />);
    const listRow = screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ });
    expect(listRow).toHaveTextContent("재발송됨");
    expect(listRow).not.toHaveTextContent("발송 실패");
    expect(screen.getByText("재발송됨")).toHaveClass("green");
    await user.click(listRow);
    expect(screen.getByText("재발송됨")).toHaveClass("green");
    expect(screen.queryByText(historyLookup === "checking" ? "확인 중" : "확인 필요")).not.toBeInTheDocument();
    expect(screen.getByText("실패 사유")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "재발송" });
    expect(retry).toBeDisabled();
    await user.click(retry);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockRetryHistory).not.toHaveBeenCalled();
    expect(mockResendJob).not.toHaveBeenCalled();
  });
  it.each([undefined, "checking", "exhausted"])("keeps a retry-blocked failure's normal label for %s lookup without retrying", async historyLookup => {
    await openRecord("failed", { resentByLogId: null, retryBlockedByLogId: "902", variables: { historyLookup } });
    expect(screen.queryByText("재발송됨")).not.toBeInTheDocument();
    expect(screen.getByText(historyLookup === "checking" ? "확인 중" : historyLookup === "exhausted" ? "확인 필요" : "발송 실패")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "재발송" });
    expect(retry).toBeDisabled();
    await userEvent.setup().click(retry);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockRetryHistory).not.toHaveBeenCalled();
    expect(mockResendJob).not.toHaveBeenCalled();
  });
  it.each([
    { draft: "an outdated draft", variables: { supersededTriggerJobId: "job-123" }, retryButtons: 0 },
    { draft: "a current draft", variables: {}, retryButtons: 1 },
  ])("shows $retryButtons retry button(s) for the failed log of $draft", async ({ variables, retryButtons }) => {
    await openRecord("failed", { variables });
    expect(screen.getByRole("button", { name: "목록으로" })).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: "재발송" })).toHaveLength(retryButtons);
  });
  it.each(["sent", "pending", "canceled", "needs_setup"])("does not retry %s logs", async status => {
    await openRecord(status);
    expect(screen.queryByRole("button", { name: "재발송" })).not.toBeInTheDocument();
  });
  it("does not offer retry to a staff member", async () => {
    mockMessageBranchRole = "staff";
    await openRecord();
    expect(screen.queryByRole("button", { name: "재발송" })).not.toBeInTheDocument();
  });
  const jobRow = { id: "job:job-123", provider: "message_job", triggerJobId: "job-123" };
  it("disables a branch-blocked resend and explains why without opening confirmation", async () => {
    await openRecord("needs_setup", { ...jobRow, resendBlockedBy: "branch" });
    const user = userEvent.setup();
    const retry = screen.getByRole("button", { name: "재발송" });
    expect(retry).toBeDisabled();
    await user.click(retry);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const trigger = retry.closest('[data-slot="hover-card-trigger"]');
    expect(trigger).not.toBeNull();
    await user.hover(trigger!);
    expect(await screen.findByText("지점 자동 전송이 꺼져 있어요")).toBeInTheDocument();
    expect(screen.getByText("이 지점의 ‘자동 전송 실행’이 꺼져 있어 재발송할 수 없어요.")).toBeInTheDocument();
    expect(mockResendJob).not.toHaveBeenCalled();
    expect(mockRetryHistory).not.toHaveBeenCalled();
  });
  it("confirms a needs_setup job resend with its bare job id and client context", async () => {
    await openRecord("needs_setup", jobRow);
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    expect(mockResendJob).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent("메시지를 다시 보낼까요?");
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    await waitFor(() => expect(mockResendJob).toHaveBeenCalledWith("job-123"));
    expect(mockUseResendJob).toHaveBeenCalledWith(client.id);
    expect(mockRetryHistory).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "재발송", variant: "success" }));
  });
  it.each(["user", "owner"])("shows the blocked account link only to an owner (%s)", async role => {
    mockMessageRole = role;
    await openRecord("needs_setup", {
      ...jobRow,
      resendBlockedBy: "recipient",
      resendBlockedRecipient: { kind: "user", id: "account-123" },
    });
    const retry = screen.getByRole("button", { name: "재발송" });
    expect(retry).toBeDisabled();
    await userEvent.setup().hover(retry.closest('[data-slot="hover-card-trigger"]')!);
    expect(await screen.findByText("자동 문자가 꺼져 있어요")).toBeInTheDocument();
    expect(Boolean(screen.queryByRole("link"))).toBe(role === "owner");
    expect(mockResendJob).not.toHaveBeenCalled();
    expect(mockRetryHistory).not.toHaveBeenCalled();
  });
  it.each([null, "", "   "])("hides job resend without a usable triggerJobId (%s)", async triggerJobId => {
    await openRecord("needs_setup", { ...jobRow, triggerJobId });
    expect(screen.queryByRole("button", { name: "재발송" })).not.toBeInTheDocument();
  });
  it.each(["sent", "pending", "failed", "canceled"])("hides job resend for %s", async status => {
    await openRecord(status, jobRow);
    expect(screen.queryByRole("button", { name: "재발송" })).not.toBeInTheDocument();
  });
  it("hides needs_setup job resend for non-managers", async () => {
    mockMessageBranchRole = "staff";
    await openRecord("needs_setup", jobRow);
    expect(screen.queryByRole("button", { name: "재발송" })).not.toBeInTheDocument();
  });
  it.each([
    ["sent", null, MESSAGE_JOB_RESEND_COPY.success, "success"],
    ["needs_setup", "새 설정 사유", MESSAGE_JOB_RESEND_COPY.stillNeedsSetup, "destructive"],
    ["canceled", "발송 취소 사유", `${MESSAGE_JOB_RESEND_COPY.notSent} 발송 취소 사유`, "destructive"],
    ["canceled", null, MESSAGE_JOB_RESEND_COPY.notSent, "destructive"],
    ["failed", null, MESSAGE_JOB_RESEND_COPY.failure, "destructive"],
  ])("matches global resend feedback for %s (%s)", async (status, reason, description, variant) => {
    mockResendJob.mockResolvedValue({ status, reason });
    await openRecord("needs_setup", jobRow);
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: MESSAGE_JOB_RESEND_COPY.action, description, variant }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    if (status === "needs_setup") {
      expect(screen.getByText("새 설정 사유")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "재발송" })).toBeInTheDocument();
    } else {
      expect(screen.queryByRole("button", { name: "목록으로" })).not.toBeInTheDocument();
    }
  });
  it.each([
    [
      "receipt_recovery_not_proven",
      `${MESSAGE_JOB_RESEND_COPY.notSent} ${MESSAGE_RECEIPT_RECOVERY_REFUSED_REASON}`,
    ],
    ["Client data changed", MESSAGE_JOB_RESEND_COPY.notSent],
  ])("never shows the raw reason %s of a canceled job resend", async (reason, description) => {
    // The toast mock keeps earlier calls, and other cases expect the same copy.
    jest.mocked(toast).mockClear();
    mockResendJob.mockResolvedValue({ status: "canceled", reason });
    await openRecord("needs_setup", jobRow);
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast).toHaveBeenCalledWith({ title: MESSAGE_JOB_RESEND_COPY.action, description, variant: "destructive" });
  });
  it.each([409, 500])("uses safe error copy for HTTP %s and closes the snapshot", async status => {
    mockResendJob.mockRejectedValue(new AxiosError("internal", "ERR_BAD_REQUEST", undefined, undefined, {
      status, statusText: "Error", data: { message: "internal" }, headers: {}, config: { headers: new AxiosHeaders() },
    }));
    await openRecord("needs_setup", jobRow);
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "재발송" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({
      title: MESSAGE_JOB_RESEND_COPY.action, variant: "destructive",
      description: status === 409 ? MESSAGE_JOB_RESEND_COPY.conflict : MESSAGE_JOB_RESEND_COPY.failure,
    }));
    expect(screen.queryByRole("button", { name: "목록으로" })).not.toBeInTheDocument();
  });
});

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [] }),
}));

jest.mock("next/navigation", () => ({
  usePathname: () => "/clients",
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { role: mockMessageRole, branchRole: mockMessageBranchRole },
    isPending: false,
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

const mockServiceRecordsQuery: {
  data: unknown;
  isError: boolean;
  isLoading: boolean;
  isPaused: boolean;
  isFetching: boolean;
  refetch: jest.Mock;
} = { data: undefined, isError: false, isLoading: false, isPaused: false, isFetching: false, refetch: jest.fn() };
let mockRenderServiceRecords = false;
const mockFitPeriod = jest.fn();
let mockOnPeriodFitted: (() => Promise<void>) | undefined;
const mockServiceRecordsRenders: Array<{ isLoading: boolean; isError: boolean }> = [];
const mockInvalidateQueries = jest.fn();

jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
}));

jest.mock("@/hooks/useServiceRecords", () => ({
  serviceRecordQueryKeys: jest.requireActual("@/hooks/useServiceRecords").serviceRecordQueryKeys,
  fetchClientServiceRecords: jest.fn(),
  resetServiceRecordLink: jest.fn(),
  useClientServiceRecords: () => mockServiceRecordsQuery,
  useKeepPeriodMismatch: () => ({ isPending: false, mutateAsync: jest.fn() }),
  useFitPeriodMismatch: () => ({ isPending: false, mutateAsync: mockFitPeriod }),
  useSendServiceRecordLink: () => ({ isPending: false, mutateAsync: jest.fn() }),
}));

jest.mock("@/hooks/useClients", () => ({
  fetchClient: jest.fn(),
}));

jest.mock("@/components/app/service-record/ServiceRecordScheduleSheet", () => ({
  ServiceRecordScheduleSheet: (props: {
    "data-component": string;
    clientId: number;
    clientName: string;
    onClose: () => void;
    onSaved: (result: { sessionCount: number }) => void;
  }) => (
    <div role="dialog" aria-label="제공기록지 일정 변경 시트" data-component={props["data-component"]} data-client-id={props.clientId}>
      <span>{props.clientName}</span>
      <button onClick={props.onClose}>시트 닫기</button>
      <button onClick={() => props.onSaved({ sessionCount: 10 })}>시트 저장됨</button>
    </div>
  ),
}));

jest.mock("@/features/clients", () => ({
  useConfirmBooking: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));

jest.mock("@/hooks/use-toast", () => ({
  toast: jest.fn(),
  useToast: () => ({ toast: jest.fn() }),
}));

jest.mock("@/hooks/use-send-client-receipt", () => ({
  useSendClientReceipt: () => {
    const [open, setOpen] = useState(false);
    return {
      open: () => setOpen(true),
      dialog: open ? {
        date: "", canSubmit: false, error: null, isPending: mockReceiptPending,
        editDate: jest.fn(), submit: jest.fn(), dismiss: () => { if (!mockReceiptPending) setOpen(false); },
      } : null,
    };
  },
}));

jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  DocRowsSkeleton: jest.requireActual("@/components/app/mobile-redesign/detail-sheet").DocRowsSkeleton,
  DetailTabPills: ({ tabs }: { tabs: Array<{ id: string; label: string }> }) => (
    <div role="tablist">{tabs.map((tab) => <button role="tab" key={tab.id}>{tab.label}</button>)}</div>
  ),
  InfoCard: ({ children, title }: { children: ReactNode; title?: string }) => (
    <section>
      {title ? <h2>{title}</h2> : null}
      {children}
    </section>
  ),
  InfoRow: ({ label, value }: { label?: string; value: ReactNode }) => (
    <div>
      {label ? <span>{label}</span> : null}
      <span>{value}</span>
    </div>
  ),
  MobileDetailActions: () => null,
  MobileDetailHeader: ({ menu }: { menu?: ReactNode }) => <header>{menu}</header>,
  MobileDetailPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  MobileDetailTabPanel: ({
    activeTab,
    children,
    tabId,
  }: {
    activeTab: string;
    children: ReactNode;
    tabId: string;
  }) => (activeTab === tabId ? <div>{children}</div> : null),
}));

jest.mock("../client-service-records", () => ({
  ClientServiceRecords: (props: { isLoading: boolean; isError: boolean; onPeriodFitted?: () => Promise<void> }) => {
    if (mockRenderServiceRecords) {
      const { ClientServiceRecords } = jest.requireActual("../client-service-records");
      return <ClientServiceRecords {...props} />;
    }
    mockOnPeriodFitted = props.onPeriodFitted;
    mockServiceRecordsRenders.push({ isLoading: props.isLoading, isError: props.isError });
    return null;
  },
}));

jest.mock("@/services/api", () => ({
  eformsignApi: { getDocument: jest.fn().mockResolvedValue({ fields: [] }), getLinkConfirmations: jest.fn().mockResolvedValue([]), voidDocument: jest.fn() },
}));

const client: Client = {
  id: 1,
  name: "고객",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: null,
  phone: null,
  primaryEmployee: {
    id: 10,
    name: "현재 제공인력",
    phone: "01011112222",
  },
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

function renderDetail(
  contractDocument: EformsignDocument | null = null,
  detailClient: Client = client,
  activeTab: DetailTabId = "basic",
  onEdit = jest.fn(),
) {
  return render(
    <ClientDetailContent
      data-component="mobile_clients_detail-sheet_stack_detail-page_content"
      client={detailClient}
      contractDocument={contractDocument}
      activeTab={activeTab}
      onTabChange={jest.fn()}
      onMessage={jest.fn()}
      onIssueContract={jest.fn()}
      onEdit={onEdit}
      onDelete={jest.fn()}
      onClientUpdated={jest.fn()}
    />,
  );
}

function contractDocumentWithDates({
  createdDate,
  updatedDate = Date.parse("2026-09-25T12:00:00Z"),
  fields = [],
}: {
  createdDate: unknown;
  updatedDate?: unknown;
  fields?: unknown[];
}): EformsignDocument {
  return {
    id: "document-1",
    document_number: "DOC-1",
    template: { id: "template-1", name: "Test Template" },
    document_name: "Test Document",
    creator: { recipient_type: "01", id: "creator@test.com", name: "Creator" },
    created_date: createdDate as number,
    last_editor: { recipient_type: "01", id: "editor@test.com", name: "Editor" },
    updated_date: updatedDate as number,
    current_status: {
      status_type: "060",
      status_doc_type: "doc",
      status_doc_detail: "detail",
      step_type: "05",
      step_index: "1",
      step_name: "Step 1",
      step_recipients: [],
      step_group: 1,
      expired_date: 0,
      _expired: false,
    },
    fields,
    next_status: [],
    previous_status: [],
    histories: [],
    recipients: [],
    detail_template_info: [],
  };
}

describe("contract void workflow", () => {
  const linkedClient: Client = { ...client, eDocId: "document-1", latestContractDocumentId: "document-1", documentStatus: "requested", hasSigned: true };
  const voidedAt = "2026-10-14T01:02:00Z";
  const document = (display_status: string): EformsignDocument => ({
    ...contractDocumentWithDates({ createdDate: Date.parse("2026-10-01T00:00:00Z") }),
    display_status,
  });
  const refresh = jest.fn();
  function renderVoid(doc = document("signed"), target = linkedClient) {
    return render(<ClientDetailContent data-component="mobile_clients_detail-sheet_content"
      client={target} contractDocument={doc} activeTab="contracts" onContractVoided={refresh}
      onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()}
      onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} />);
  }
  beforeEach(() => {
    jest.mocked(eformsignApi.voidDocument).mockReset();
    jest.mocked(toast).mockClear();
    refresh.mockClear();
  });
  it("closes only the void confirmation and guards its Back entry while voiding", async () => {
    let finish!: (response: Awaited<ReturnType<typeof eformsignApi.voidDocument>>) => void;
    jest.mocked(eformsignApi.voidDocument).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    renderVoid();
    expect(backLayer("void")).toEqual([false, expect.any(Function), { closeDisabled: false }]);
    const open = () => fireEvent.click(screen.getByRole("button", { name: CONTRACT_VOID_COPY.action }));
    open();
    expect(backLayer("void")).toEqual([true, expect.any(Function), { closeDisabled: false }]);

    act(() => backLayer("void")[1]());
    expect(backLayer("void")[0]).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "문서 보기" })).toBeVisible();

    open();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: CONTRACT_VOID_COPY.confirm }));
    expect(backLayer("void")).toEqual([true, expect.any(Function), { closeDisabled: true }]);
    act(() => backLayer("void")[1]());
    expect(screen.getByRole("dialog")).toBeVisible();
    await act(async () => finish({ documentId: "document-1", voidedAt, voidedByName: null, displayStatus: "voided" }));
    expect(backLayer("void")[0]).toBe(false);
  });

  it.each(["003", "060"])("voided overrides provider code %s and shows time/name with no action", (code) => {
    const doc = document("voided");
    doc.current_status.status_type = code;
    doc.voided_at = voidedAt;
    doc.voided_by_name = "담당자";
    renderVoid(doc, { ...linkedClient, hasSigned: false });
    expect(screen.getAllByText("파기됨").length).toBeGreaterThan(0);
    expect(screen.getByText("파기")).toBeInTheDocument();
    expect(screen.getByText(`${formatMessageDateTimeCompact(voidedAt)} · 담당자`)).toBeInTheDocument();
    expect(screen.getByText("서명 대기자").parentElement).toHaveTextContent("-");
    expect(screen.queryByRole("button", { name: CONTRACT_VOID_COPY.action })).not.toBeInTheDocument();
    expect(screen.queryByText("서명 완료")).not.toBeInTheDocument();
  });
  it("uses the void timestamp even when display status lags and the actor is unknown", () => {
    renderVoid({ ...document("signed"), voided_at: voidedAt, voided_by_name: null });
    expect(screen.getByText(`${formatMessageDateTimeCompact(voidedAt)} · 알 수 없음`)).toBeInTheDocument();
    expect(screen.getAllByText("파기됨").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: CONTRACT_VOID_COPY.action })).not.toBeInTheDocument();
  });
  it("honors display_status voided without a timestamp regardless of a completed code", () => {
    const doc = document("voided");
    doc.current_status.status_type = "003";
    renderVoid(doc, { ...linkedClient, documentStatus: "completed" });
    expect(screen.getAllByText("파기됨").length).toBeGreaterThan(0);
    expect(screen.queryByText("계약 완료")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: CONTRACT_VOID_COPY.action })).not.toBeInTheDocument();
  });
  it("uses only the coarse voided status when no document is loaded", () => {
    renderDetail(null, { ...linkedClient, documentStatus: "voided" }, "contracts");
    expect(screen.getAllByText("파기됨").length).toBeGreaterThan(0);
    expect(screen.queryByText("파기")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: CONTRACT_VOID_COPY.action })).not.toBeInTheDocument();
  });
  it.each(["revoked", "expired"])("does not offer void for %s", (status) => {
    renderVoid(document(status));
    expect(screen.queryByRole("button", { name: CONTRACT_VOID_COPY.action })).not.toBeInTheDocument();
  });
  it("does not void an older linked document or inherit the latest contract's voided badge", () => {
    renderVoid(document("signed"), { ...linkedClient, latestContractDocumentId: "newer", documentStatus: "voided" });
    expect(screen.getAllByText("서명 완료").length).toBeGreaterThan(0);
    expect(screen.queryByText("파기됨")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: CONTRACT_VOID_COPY.action })).not.toBeInTheDocument();
  });
  it("keeps the loaded document's status even when the same client's coarse status is voided", () => {
    renderVoid(document("signed"), { ...linkedClient, documentStatus: "voided" });
    expect(screen.queryByText("파기됨")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: CONTRACT_VOID_COPY.action })).toBeInTheDocument();
  });
  it("shows shared confirmation copy and cancels without a request", async () => {
    renderVoid();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: CONTRACT_VOID_COPY.action }));
    const dialog = screen.getByRole("dialog", { name: CONTRACT_VOID_COPY.confirmTitle });
    expect(dialog).toHaveAccessibleDescription("파기하면 되돌릴 수 없습니다. 서명 전 계약서는 서명 링크도 함께 취소됩니다. 계약을 파기할까요?");
    expect(screen.getByRole("button", { name: CONTRACT_VOID_COPY.cancel })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: CONTRACT_VOID_COPY.cancel }));
    expect(eformsignApi.voidDocument).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("submits once, disables pending actions, ignores dismissal, and refreshes on success", async () => {
    let resolve!: (response: Awaited<ReturnType<typeof eformsignApi.voidDocument>>) => void;
    jest.mocked(eformsignApi.voidDocument).mockImplementation(() => new Promise((done) => { resolve = done; }));
    renderVoid();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: CONTRACT_VOID_COPY.action }));
    await user.click(screen.getByRole("button", { name: CONTRACT_VOID_COPY.confirm }));
    const pending = screen.getByRole("button", { name: "처리 중" });
    expect(pending).toBeDisabled();
    expect(screen.getByRole("button", { name: CONTRACT_VOID_COPY.cancel })).toBeDisabled();
    await user.click(pending);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(eformsignApi.voidDocument).toHaveBeenCalledTimes(1);
    expect(eformsignApi.voidDocument).toHaveBeenCalledWith("document-1");
    await act(async () => resolve({ documentId: "document-1", voidedAt, voidedByName: null, displayStatus: "voided" }));
    expect(toast).toHaveBeenCalledWith({ title: CONTRACT_VOID_COPY.success });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it.each([
    [409, { isAxiosError: true, response: { status: 409 } }, CONTRACT_VOID_COPY.conflict, false],
    [500, { isAxiosError: true, response: { status: 500 } }, CONTRACT_VOID_COPY.failure, true],
    ["network", new Error("network"), CONTRACT_VOID_COPY.failure, true],
  ])("refreshes after %s and preserves the correct modal state", async (_name, error, copy, staysOpen) => {
    jest.mocked(eformsignApi.voidDocument).mockRejectedValue(error);
    renderVoid();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: CONTRACT_VOID_COPY.action }));
    await user.click(screen.getByRole("button", { name: CONTRACT_VOID_COPY.confirm }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(toast).toHaveBeenCalledWith({ title: copy, variant: "destructive" });
    if (staysOpen) expect(screen.getByRole("dialog")).toBeInTheDocument();
    else expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("ClientDetailContent", () => {
  it("keeps the fit success and shows the refresh notice when client reload rejects", async () => {
    const { fetchClient } = await import("@/hooks/useClients");
    let rejectReload!: (reason: Error) => void;
    jest.mocked(fetchClient).mockClear().mockReturnValue(new Promise((_resolve, reject) => { rejectReload = reject; }));
    mockFitPeriod.mockReset().mockResolvedValue({ startDate: "2026-10-30", endDate: "2026-11-17" });
    jest.mocked(toast).mockClear();
    const previousQuery = { ...mockServiceRecordsQuery };
    Object.assign(mockServiceRecordsQuery, {
      isError: false, isLoading: false, isPaused: false, isFetching: false,
      data: {
        record: { startDate: "2026-11-02", endDate: "2026-11-17", totalSessions: 1, signatureDocs: [], sessions: [], status: "IN_PROGRESS" },
        assignments: [{
          scheduleId: 1, startDate: "2026-11-02", endDate: "2026-11-17", replaced: false,
          employee: { id: 1, name: "QA-provider", phone: null },
          link: { status: "none", sentCount: 0, token: null }, totalSessions: 1, header: null, signatureDoc: null,
          sessions: [{ sessionIndex: 1, serviceDate: "2026-10-30", locked: true, answers: {} }],
        }],
      },
    });
    const onClientUpdated = jest.fn();
    mockRenderServiceRecords = true;
    const view = render(<ClientDetailContent
      data-component="mobile_clients_detail-sheet_stack_detail-page_content"
      client={client} activeTab="serviceRecords"
      onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()}
      onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={onClientUpdated}
    />);
    try {
      await userEvent.click(screen.getByRole("button", { name: "변경" }));
      expect(mockFitPeriod).toHaveBeenCalledWith({ clientId: client.id });
      expect(fetchClient).toHaveBeenCalledWith(client.id);
      expect(screen.getByRole("button", { name: "유지" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "변경" })).toBeDisabled();
      const toastsWhileReloading = jest.mocked(toast).mock.calls.slice();
      await act(async () => { rejectReload(new Error("offline")); });
      expect(toastsWhileReloading).toEqual([[{
        variant: "success", description: "서비스 시작일을 2026.10.30으로 바꿨어요",
      }]]);
      expect(toast).toHaveBeenNthCalledWith(2, {
        variant: "destructive",
        description: "저장했어요. 고객 정보를 다시 불러오지 못했으니 화면을 새로고침해 주세요",
      });
      expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ description: "서비스 기간을 처리하지 못했어요" }));
      expect(onClientUpdated).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "유지" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "변경" })).toBeEnabled();
    } finally {
      view.unmount();
      mockRenderServiceRecords = false;
      Object.assign(mockServiceRecordsQuery, previousQuery);
    }
  });
  it("refetches the fitted client and displays its new start date in the open detail", async () => {
    const { fetchClient } = await import("@/hooks/useClients");
    const initial = { ...client, startDate: "2026-11-02", endDate: "2026-11-17" };
    const fresh = { ...initial, startDate: "2026-10-30" };
    jest.mocked(fetchClient).mockClear().mockResolvedValue(fresh);
    const onClientUpdated = jest.fn();
    mockOnPeriodFitted = undefined;
    function OpenDetail({ activeTab }: { activeTab: DetailTabId }) {
      const [detailClient, setDetailClient] = useState<Client>(initial);
      return <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={detailClient} activeTab={activeTab}
        onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()}
        onEdit={jest.fn()} onDelete={jest.fn()}
        onClientUpdated={(updated) => { onClientUpdated(updated); setDetailClient(updated); }}
      />;
    }
    const view = render(<OpenDetail activeTab="basic" />);
    expect(screen.getByText("시작일").closest("div")).toHaveTextContent("2026.11.02");
    view.rerender(<OpenDetail activeTab="serviceRecords" />);
    expect(mockOnPeriodFitted).toEqual(expect.any(Function));
    await act(async () => { await mockOnPeriodFitted?.(); });
    expect(fetchClient).toHaveBeenCalledTimes(1);
    expect(fetchClient).toHaveBeenCalledWith(client.id);
    expect(onClientUpdated).toHaveBeenCalledTimes(1);
    expect(onClientUpdated).toHaveBeenCalledWith(fresh);
    view.rerender(<OpenDetail activeTab="basic" />);
    expect(screen.getByText("시작일").closest("div")).toHaveTextContent("2026.10.30");
    expect(screen.queryByText("2026.11.02")).not.toBeInTheDocument();
  });
  it("keeps only the four supported detail tabs", () => {
    renderDetail(null, {
      ...client,
    });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "기본 정보", "계약서 정보", "알림 발송", "제공기록지",
    ]);
    expect(screen.queryByRole("tab", { name: "일정 변경" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "승인" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "거부" })).not.toBeInTheDocument();
  });
  it.each([
    ["unsigned", false, "고객 (고객)"],
    ["signed while provider review is pending", true, "-"],
  ])("uses hasSigned to show the %s pending signer", (_state, hasSigned, pendingSigner) => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      hasSigned,
      documentStatus: "requested" as const,
    };
    const contractDocument = {
      id: "document-1",
      current_status: {
        status_type: "070",
        step_type: "06",
        step_name: "제공기관 확인",
      },
    } as EformsignDocument;

    renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getByText("서명 대기자").closest("div")).toHaveTextContent(pendingSigner);
  });
  it.each([
    ["unsigned", false, "서명 요청됨", "서명 완료"],
    ["signed while provider review is pending", true, "서명 완료", "서명 요청됨"],
  ])("labels the %s contract stage from hasSigned", (_state, hasSigned, shown, hidden) => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      hasSigned,
      documentStatus: "requested" as const,
    };
    const contractDocument = {
      id: "document-1",
      current_status: { status_type: "070", step_type: "06", step_name: "제공기관 확인" },
    } as EformsignDocument;

    renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getByText("현재 단계").closest("div")).toHaveTextContent(shown);
    expect(screen.queryAllByText(hidden)).toHaveLength(0);
  });
  it.each([
    ["display_status", { display_status: "rejected_by_reviewer" }],
    ["the 071 status code when display_status is absent", {}],
  ])("shows a rejected contract as 반려됨 with the solid badge, from %s — never 서명 완료", (_source, extra) => {
    // The backend reports a 071 contract as documentStatus requested + hasSigned, which the coarse
    // summary alone would read as 서명 완료.
    const detailClient = {
      ...client,
      eDocId: "document-1",
      hasSigned: true,
      documentStatus: "requested" as const,
    };
    const contractDocument = {
      id: "document-1",
      current_status: { status_type: "071", step_type: "06", step_name: "제공기관 확인" },
      ...extra,
    } as EformsignDocument;

    const { container } = renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getByText("현재 단계").closest("div")).toHaveTextContent("반려됨");
    expect(screen.queryAllByText("서명 완료")).toHaveLength(0);
    const cardBadge = container.querySelector(
      '[data-component$="_contract-card_doc-row"] .badge-mini',
    );
    expect(cardBadge).toHaveTextContent("반려됨");
    expect(cardBadge).toHaveClass("burgundy-solid");
  });

  it.each([
    ["signed", "070", "signed", "서명 완료", "green"],
    ["review", "060", "review", "검토 필요", "orange"],
    ["pending", "060", "pending", "서명 대기", "primary"],
  ])("shows the latest contract's own %s status, never the coarse client summary", (_state, statusType, displayStatus, label, tone) => {
    // The summary reads 서명 완료 whenever hasSigned, which includes a contract still at the
    // provider-review step; the document's display status must decide, as on the list and desktop.
    const detailClient = {
      ...client,
      eDocId: "document-1",
      hasSigned: true,
      documentStatus: "requested" as const,
    };
    const contractDocument = {
      id: "document-1",
      display_status: displayStatus,
      current_status: {
        status_type: statusType,
        step_type: "06",
        step_name: "제공기관 확인",
      },
    } as EformsignDocument;

    const { container } = renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getByText("현재 단계").closest("div")).toHaveTextContent(label);
    if (label !== "서명 완료") expect(screen.queryAllByText("서명 완료")).toHaveLength(0);
    expect(screen.queryAllByText("반려됨")).toHaveLength(0);
    const cardBadge = container.querySelector(
      '[data-component$="_contract-card_doc-row"] .badge-mini',
    );
    expect(cardBadge).toHaveTextContent(label);
    expect(cardBadge).toHaveClass(tone);
    expect(cardBadge).not.toHaveClass("burgundy-solid");
  });

  it("labels an unassigned latest contract the way the desktop card does", () => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      hasSigned: true,
      documentStatus: "requested" as const,
    };
    const contractDocument = {
      id: "document-1",
      display_status: "unassigned",
      current_status: { status_type: "060", step_type: "06", step_name: "제공기관 확인" },
    } as EformsignDocument;

    renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getByText("현재 단계").closest("div")).toHaveTextContent("고객 등록 필요");
  });

  it("falls back to the client summary when there is no contract document", () => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      hasSigned: true,
      documentStatus: "requested" as const,
    };

    renderDetail(null, detailClient, "contracts");

    expect(screen.getByText("현재 단계").closest("div")).toHaveTextContent("서명 완료");
    expect(screen.queryAllByText("반려됨")).toHaveLength(0);
  });

  it("keeps the completed contract badge for completed documents", () => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      hasSigned: true,
      documentStatus: "completed" as const,
    };
    const contractDocument = {
      id: "document-1",
      current_status: {
        status_type: "003",
        step_type: "",
        step_name: "",
      },
    } as EformsignDocument;

    renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getAllByText("계약 완료").length).toBeGreaterThan(0);
    expect(screen.getByText("서명 대기자").closest("div")).toHaveTextContent("-");
  });

  it("uses the document created date for both non-completed sent-date labels", () => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      startDate: "2026-09-21",
      documentStatus: "requested" as const,
    };
    const contractDocument = contractDocumentWithDates({
      createdDate: Date.parse("2026-09-18T12:00:00Z"),
    });

    renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getByText("발송 날짜 2026.09.18")).toBeInTheDocument();
    expect(screen.getByText("발송일").closest("div")).toHaveTextContent("2026.09.18");
    expect(screen.queryByText("발송 날짜 2026.09.21")).not.toBeInTheDocument();
  });

  it.each([
    ["null created date", null],
    ["zero created date", 0],
    ["invalid created date", "not-a-timestamp"],
    ["non-numeric created date", Number.NaN],
  ])("shows unknown sent dates when %s despite a valid service start", (_label, createdDate) => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      startDate: "2026-09-21",
      documentStatus: "requested" as const,
    };
    const contractDocument = contractDocumentWithDates({ createdDate });

    renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getByText("발송 날짜 -")).toBeInTheDocument();
    expect(screen.getByText("발송일").closest("div")).toHaveTextContent("-");
    expect(screen.queryByText("2026.09.21")).not.toBeInTheDocument();
  });

  it("shows unknown sent dates when the document and service start dates are missing", () => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      startDate: null,
      documentStatus: "requested" as const,
    };
    renderDetail(null, detailClient, "contracts");

    expect(screen.getByText("발송 날짜 -")).toBeInTheDocument();
    expect(screen.getByText("발송일").closest("div")).toHaveTextContent("-");
  });

  it("keeps the completed date derivation while using created date for the sent row", () => {
    const detailClient = {
      ...client,
      eDocId: "document-1",
      startDate: "2026-09-21",
      hasSigned: true,
      documentStatus: "completed" as const,
    };
    const contractDocument = contractDocumentWithDates({
      createdDate: Date.parse("2026-09-18T12:00:00Z"),
      updatedDate: Date.parse("2026-09-25T12:00:00Z"),
      fields: [{ id: "계약 서명 날짜", value: "20260923" }],
    });

    renderDetail(contractDocument, detailClient, "contracts");

    expect(screen.getByText("완료 날짜 2026.09.25")).toBeInTheDocument();
    expect(screen.getByText("발송일").closest("div")).toHaveTextContent("2026.09.18");
    expect(screen.getByText("완료일").closest("div")).toHaveTextContent("2026.09.25");
    expect(screen.queryByText("2026.09.21")).not.toBeInTheDocument();
  });

  it("should show the currently assigned employee phone when the contract has no phone", () => {
    renderDetail();

    expect(screen.getByText("주 담당 인력 연락처")).toBeInTheDocument();
    expect(screen.getByText("010-1111-2222")).toBeInTheDocument();
  });

  it("should prefer the currently assigned employee phone over a stale contract phone", () => {
    const contractDocument = {
      fields: [
        {
          id: "caretaker1Contact",
          value: "01099998888",
        },
      ],
    } as EformsignDocument;

    renderDetail(contractDocument);

    expect(screen.getByText("010-1111-2222")).toBeInTheDocument();
    expect(screen.queryByText("01099998888")).not.toBeInTheDocument();
  });

  it("formats the customer phone like desktop", () => {
    renderDetail(null, {
      ...client,
      phone: "01027700718",
    });

    expect(screen.getByText("010-2770-0718")).toBeInTheDocument();
  });

  it("opens the receipt-date field from the customer overflow menu before a contract exists", async () => {
    const user = userEvent.setup();
    renderDetail();

    await user.click(screen.getByRole("button", { name: "고객 옵션" }));
    await user.click(screen.getByRole("menuitem", { name: /본인부담금 영수증 발송/ }));

    const dialog = screen.getByRole("dialog", { name: "본인부담금 영수증 발송" });
    expect(within(dialog).getByRole("textbox", { name: "본인부담금 납부일" })).toHaveValue("");
    expect(within(dialog).getByRole("button", { name: "취소" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "전송" })).toBeDisabled();
  });

  it("edits a customer from the options menu without traversing history", async () => {
    const realHook = jest.requireActual<typeof import("@/hooks/use-back-closes-layer")>("@/hooks/use-back-closes-layer");
    realHook.resetBackClosesLayerForTests();
    window.history.replaceState(null, "");
    jest.mocked(useBackClosesLayer).mockImplementation(realHook.useBackClosesLayer);
    const go = jest.spyOn(window.history, "go").mockImplementation(() => undefined);
    jest.useFakeTimers();
    const onEdit = jest.fn();
    const { unmount } = renderDetail(null, client, "basic", onEdit);

    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      await user.click(screen.getByRole("button", { name: "고객 옵션" }));
      await user.click(screen.getByRole("menuitem", { name: "수정" }));
      act(() => jest.runOnlyPendingTimers());

      expect(onEdit).toHaveBeenCalledTimes(1);
      expect(onEdit).toHaveBeenCalledWith(client);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(go).not.toHaveBeenCalled();
    } finally {
      unmount();
      realHook.resetBackClosesLayerForTests();
      window.history.replaceState(null, "");
      jest.mocked(useBackClosesLayer).mockReset();
      go.mockRestore();
      jest.useRealTimers();
    }
  });

  it.each([false, true])("uses receipt dismiss for Back with pending=%s", async (pending) => {
    mockReceiptPending = pending;
    try {
      renderDetail();
      expect(backLayer("receipt")).toEqual([false, expect.any(Function), { closeDisabled: undefined }]);
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "고객 옵션" }));
      await user.click(screen.getByRole("menuitem", { name: /본인부담금 영수증 발송/ }));
      const dialog = screen.getByRole("dialog", { name: "본인부담금 영수증 발송" });
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(backLayer("receipt")).toEqual([true, expect.any(Function), { closeDisabled: pending }]);

      act(() => backLayer("receipt")[1]());
      expect(backLayer("receipt")[0]).toBe(pending);
      if (pending) {
        expect(dialog).toBeVisible();
      } else {
        expect(dialog).not.toBeInTheDocument();
        expect(screen.getByRole("tablist")).toBeVisible();
      }
    } finally {
      mockReceiptPending = false;
    }
  });

  it("should show employee phone rows with a dash when phone numbers are missing", () => {
    renderDetail(null, {
      ...client,
      primaryEmployee: {
        ...client.primaryEmployee!,
        phone: null,
      },
    });

    expect(screen.getByText("주 담당 인력 연락처").closest("div")).toHaveTextContent("-");
    expect(screen.getByText("보조 담당 인력 연락처").closest("div")).toHaveTextContent("-");
  });

  it("should match desktop labels and service duration rows", () => {
    renderDetail(null, { ...client, duration: 10 });

    expect(screen.getByText("담당 관리사")).toBeInTheDocument();
    expect(screen.getByText("주 담당 인력")).toBeInTheDocument();
    expect(screen.getByText("보조 담당 인력")).toBeInTheDocument();
    expect(screen.getByText("서비스 기간").closest("div")).toHaveTextContent("10일");
    expect(screen.queryByText("계약 서명일")).not.toBeInTheDocument();
    expect(screen.queryByText("본인부담금 수령일")).not.toBeInTheDocument();
  });

  it("shows an original failure and its successful retry as separate history items", () => {
    const baseLog: ClientNotificationLogRecord = {
      id: 49,
      provider: "aligo_sms",
      templateKey: "service_record_link_sms",
      receiver: "01012345678",
      recipientPhone: "01012345678",
      recipientName: "관리사",
      clientId: client.id,
      status: "failed",
      messageBody: "제공기록지 작성 링크",
      errorMessage: "등록/인증되지 않은 발신번호입니다.",
      createdAt: "2026-07-22T17:13:11.811Z",
      ruleName: "제공기록지 작성 링크",
      variables: {},
    };

    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={client}
        contractDocument={null}
        activeTab="message"
        notificationLogs={[
          {
            ...baseLog,
            id: 50,
            status: "sent",
            errorMessage: null,
            createdAt: "2026-07-22T17:30:00.850Z",
            variables: { retryOfLogId: "49", retryAttempt: "2" },
          },
          baseLog,
        ]}
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={jest.fn()}
      />,
    );

    expect(screen.getAllByText("메시지 · 제공기록지 작성 링크")).toHaveLength(2);
    expect(screen.getByText("발송 실패")).toBeInTheDocument();
    expect(screen.getByText("발송 성공")).toBeInTheDocument();
  });

  it("uses the effective message time for ordering, rows, and opened detail", async () => {
    const canceledLog: ClientNotificationLogRecord = {
      id: 51,
      provider: "aligo_sms",
      templateKey: "service_record_link_sms",
      receiver: "01012345678",
      recipientPhone: "01012345678",
      recipientName: "관리사",
      clientId: client.id,
      status: "canceled",
      messageBody: "제공기록지 작성 링크",
      errorMessage: "취소됨",
      createdAt: "2026-09-18T17:32:00.000Z",
      lastAttemptAt: "2026-09-18T18:34:00.000Z",
      updatedAt: "2026-09-18T18:20:00.000Z",
      ruleName: "제공기록지 작성 링크",
      variables: {},
    };
    const legacyLog: ClientNotificationLogRecord = {
      id: 52,
      provider: "aligo_sms",
      templateKey: "manual_sms",
      receiver: "01012345678",
      recipientPhone: "01012345678",
      recipientName: "관리사",
      clientId: client.id,
      status: "sent",
      messageBody: "수동 메시지",
      errorMessage: null,
      createdAt: "2026-09-18T18:10:00.000Z",
      ruleName: null,
      variables: {},
    };

    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={client}
        contractDocument={null}
        activeTab="message"
        notificationLogs={[legacyLog, canceledLog]}
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={jest.fn()}
      />,
    );

    const messageRows = screen.getAllByRole("button").filter((row) => row.textContent?.includes("메시지 ·"));
    expect(messageRows[0]).toHaveTextContent("제공기록지 작성 링크");
    const rowTime = messageRows[0].querySelector(".doc-meta")?.textContent;
    expect(rowTime).toBeTruthy();

    await userEvent.setup().click(messageRows[0]);

    expect(screen.getByText(`메시지 · ${rowTime}`)).toBeInTheDocument();
  });

  it("falls back to updatedAt for a canceled row when lastAttemptAt is absent", async () => {
    const log: ClientNotificationLogRecord = {
      id: 54,
      provider: "aligo_sms",
      templateKey: "service_record_link_sms",
      receiver: "01012345678",
      recipientPhone: "01012345678",
      recipientName: "관리사",
      clientId: client.id,
      status: "canceled",
      messageBody: "제공기록지 작성 링크",
      errorMessage: "사용자가 발송을 취소했습니다.",
      createdAt: "2026-09-18T17:32:00.000Z",
      lastAttemptAt: null,
      updatedAt: "2026-09-18T18:34:00.000Z",
      ruleName: "제공기록지 작성 링크",
      variables: {},
    };
    const expectedUpdatedTime = formatMessageDateTimeCompact(log.updatedAt ?? null);
    const createdTime = formatMessageDateTimeCompact(log.createdAt);

    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={client}
        contractDocument={null}
        activeTab="message"
        notificationLogs={[log]}
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={jest.fn()}
      />,
    );

    const row = screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ });
    expect(expectedUpdatedTime).not.toBe(createdTime);
    expect(row.querySelector(".doc-meta")).toHaveTextContent(expectedUpdatedTime);
    expect(row.querySelector(".doc-meta")).not.toHaveTextContent(createdTime);

    await userEvent.setup().click(row);

    expect(screen.getByText(`메시지 · ${expectedUpdatedTime}`)).toBeInTheDocument();
    expect(screen.queryByText(`메시지 · ${createdTime}`)).not.toBeInTheDocument();
  });

  it.each([
    ["canceled", "취소 사유", "사용자가 발송을 취소했습니다."],
    ["failed", "실패 사유", "발신번호 인증에 실패했습니다."],
    ["needs_setup", "추가 필요 정보", "연락처가 연결되지 않았습니다."],
  ] as const)("shows only the %s reason in the real history detail", async (status, reasonLabel, reason) => {
    const view = render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={client}
        contractDocument={null}
        activeTab="message"
        notificationLogs={[{
          id: status === "canceled" ? 61 : 62,
          provider: "aligo_sms",
          templateKey: "service_record_link_sms",
          receiver: "01012345678",
          recipientPhone: "01012345678",
          recipientName: "관리사",
          clientId: client.id,
          status,
          messageBody: "제공기록지 작성 링크",
          errorMessage: reason,
          createdAt: "2026-09-18T18:34:00.000Z",
          ruleName: "제공기록지 작성 링크",
          variables: {},
        }]}
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={jest.fn()}
      />,
    );

    await userEvent.setup().click(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ }));

    expect(screen.getByText(reasonLabel)).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
    for (const otherLabel of ["실패 사유", "취소 사유", "추가 필요 정보"]) {
      if (otherLabel !== reasonLabel) expect(screen.queryByText(otherLabel)).not.toBeInTheDocument();
    }
    // The same numeric failed-log rule as the global messages page applies.
    expect(Boolean(screen.queryByRole("button", { name: "재발송" }))).toBe(status === "failed");
    view.unmount();
  });

  it("does not show a reason for a sent message in the real history detail", async () => {
    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={client}
        contractDocument={null}
        activeTab="message"
        notificationLogs={[{
          id: 63,
          provider: "aligo_sms",
          templateKey: "service_record_link_sms",
          receiver: "01012345678",
          recipientPhone: "01012345678",
          recipientName: "관리사",
          clientId: client.id,
          status: "sent",
          messageBody: "제공기록지 작성 링크",
          errorMessage: "이 값은 표시되면 안 됩니다.",
          createdAt: "2026-09-18T18:34:00.000Z",
          ruleName: "제공기록지 작성 링크",
          variables: {},
        }]}
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={jest.fn()}
      />,
    );

    await userEvent.setup().click(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ }));

    expect(screen.queryByText("실패 사유")).not.toBeInTheDocument();
    expect(screen.queryByText("취소 사유")).not.toBeInTheDocument();
    expect(screen.queryByText("이 값은 표시되면 안 됩니다.")).not.toBeInTheDocument();
  });
  it("says only recent records are shown when the server holds older ones", () => {
    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={client}
        contractDocument={null}
        activeTab="message"
        notificationLogs={[{
          id: 70,
          provider: "aligo_sms",
          templateKey: "service_record_link_sms",
          receiver: "01012345678",
          recipientPhone: "01012345678",
          recipientName: "관리사",
          clientId: client.id,
          status: "sent",
          messageBody: "제공기록지 작성 링크",
          errorMessage: null,
          createdAt: "2026-09-18T18:34:00.000Z",
          ruleName: "제공기록지 작성 링크",
          variables: {},
        }]}
        hasMoreNotificationLogs
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={jest.fn()}
      />,
    );

    expect(screen.getByText("최근 발송 기록만 표시하고 있어요")).toBeInTheDocument();
  });

  it("shows no truncation notice for a complete history", () => {
    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={client}
        contractDocument={null}
        activeTab="message"
        notificationLogs={[]}
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={jest.fn()}
      />,
    );

    expect(screen.queryByText("최근 발송 기록만 표시하고 있어요")).not.toBeInTheDocument();
  });

  it("does not show the truncation notice over a failed history load", () => {
    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={client}
        contractDocument={null}
        activeTab="message"
        notificationLogs={[]}
        hasMoreNotificationLogs
        isNotificationLogsError
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={jest.fn()}
      />,
    );

    expect(screen.getByText("발송 내역을 불러오지 못했습니다.")).toBeInTheDocument();
    expect(screen.queryByText("최근 발송 기록만 표시하고 있어요")).not.toBeInTheDocument();
  });

  describe("failed history refetch over cached logs", () => {
    const cachedLog: ClientNotificationLogRecord = {
      id: 902, provider: "aligo_sms", templateKey: "service_record_link_sms", status: "sent",
      receiver: "01012345678", messageBody: "내용", variables: {},
      recipientName: null, clientId: null, errorMessage: null, ruleName: "제공기록지 작성 링크",
      createdAt: "2026-10-12T00:00:00Z",
    };
    const renderMessageTab = (props: Record<string, unknown>) =>
      render(
        <ClientDetailContent
          data-component="mobile_clients_detail-sheet_stack_detail-page_content"
          client={client}
          contractDocument={null}
          activeTab="message"
          onTabChange={jest.fn()}
          onMessage={jest.fn()}
          onIssueContract={jest.fn()}
          onEdit={jest.fn()}
          onDelete={jest.fn()}
          onClientUpdated={jest.fn()}
          {...props}
        />,
      );

    it("keeps the cached logs and shows a notice whose retry refetches", async () => {
      const onRetryNotificationLogs = jest.fn();
      renderMessageTab({ notificationLogs: [cachedLog], isNotificationLogsError: true, onRetryNotificationLogs });

      const row = screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ });
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
      expect(alert).toHaveAttribute("data-size", "inline");
      // The notice sits above the cached rows, and the no-data error UI is not used.
      expect(alert.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByText("발송 내역을 불러오지 못했습니다.")).not.toBeInTheDocument();

      await userEvent.setup().click(screen.getByRole("button", { name: "다시 시도" }));
      expect(onRetryNotificationLogs).toHaveBeenCalledTimes(1);
    });

    it("disables the notice's retry while a refetch is in flight", () => {
      renderMessageTab({
        notificationLogs: [cachedLog],
        isNotificationLogsError: true,
        isNotificationLogsRetrying: true,
        onRetryNotificationLogs: jest.fn(),
      });

      expect(screen.getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
    });

    it("shows no notice over cached logs when the load succeeded", () => {
      renderMessageTab({ notificationLogs: [cachedLog] });

      expect(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ })).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    describe("while a message detail is open", () => {
      const detailProps = (extra: Record<string, unknown> = {}) => ({
        notificationLogs: [{ ...cachedLog, messageBody: "열린 메시지 본문" }],
        onRetryNotificationLogs: jest.fn(),
        ...extra,
      });
      const renderOpenDetail = async (extra: Record<string, unknown> = {}) => {
        const props = detailProps(extra);
        const view = renderMessageTab(props);
        await userEvent.setup().click(screen.getByRole("button", { name: /메시지 · 제공기록지 작성 링크/ }));
        expect(screen.getByText("열린 메시지 본문")).toBeInTheDocument();
        return { view, props };
      };
      const rerenderWith = (view: ReturnType<typeof renderMessageTab>, props: Record<string, unknown>) =>
        view.rerender(
          <ClientDetailContent
            data-component="mobile_clients_detail-sheet_stack_detail-page_content"
            client={client}
            contractDocument={null}
            activeTab="message"
            onTabChange={jest.fn()}
            onMessage={jest.fn()}
            onIssueContract={jest.fn()}
            onEdit={jest.fn()}
            onDelete={jest.fn()}
            onClientUpdated={jest.fn()}
            {...props}
          />,
        );

      it("shows the notice above the kept message body after a failed refetch, and its retry refetches", async () => {
        const { view, props } = await renderOpenDetail();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();

        rerenderWith(view, { ...props, isNotificationLogsError: true });

        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
        expect(alert).toHaveAttribute("data-size", "inline");
        const body = screen.getByText("열린 메시지 본문");
        expect(alert.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        await userEvent.setup().click(screen.getByRole("button", { name: "다시 시도" }));
        expect(props.onRetryNotificationLogs).toHaveBeenCalledTimes(1);
      });

      it("disables the notice's retry while a refetch is in flight", async () => {
        const { view, props } = await renderOpenDetail();

        rerenderWith(view, { ...props, isNotificationLogsError: true, isNotificationLogsRetrying: true });

        expect(screen.getByText("열린 메시지 본문")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
      });

      it("shows no notice over the open detail when the load succeeded", async () => {
        await renderOpenDetail();

        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      });
    });

    it("keeps the truncation notice over cached logs after a failed refetch", () => {
      renderMessageTab({ notificationLogs: [cachedLog], hasMoreNotificationLogs: true, isNotificationLogsError: true });

      expect(screen.getByText("최근 발송 기록만 표시하고 있어요")).toBeInTheDocument();
    });
  });

  describe("detail-empty-state slot", () => {
    const baseProps = {
      "data-component": "mobile_clients_detail-sheet_stack_detail-page_content",
      client,
      contractDocument: null,
      onTabChange: jest.fn(),
      onMessage: jest.fn(),
      onIssueContract: jest.fn(),
      onEdit: jest.fn(),
      onDelete: jest.fn(),
      onClientUpdated: jest.fn(),
    } as const;
    const slotted = (container: HTMLElement) =>
      Array.from(container.querySelectorAll(".detail-empty-state"));

    it.each([
      ["loading", { isNotificationLogsLoading: true }],
      ["error", { isNotificationLogsError: true }],
      ["empty", {}],
    ] as const)("marks the %s message history state with its component slot", (_name, flags) => {
      const { container } = render(
        <ClientDetailContent {...baseProps} activeTab="message" notificationLogs={[]} {...flags} />,
      );
      const states = _name === "loading"
        ? screen.getAllByRole("status", { name: "발송 내역을 불러오는 중" })
        : slotted(container);
      expect(states).toHaveLength(1);
      expect(states[0]).toHaveAttribute("data-slot", _name === "loading" ? "loading-state" : "detail-empty-state");
      if (_name === "loading") expect(slotted(container)).toHaveLength(0);
    });

    it("marks the truncation notice and the empty contract card with data-slot", () => {
      const truncated = render(
        <ClientDetailContent
          {...baseProps}
          activeTab="message"
          notificationLogs={[]}
          hasMoreNotificationLogs
        />,
      );
      const notices = slotted(truncated.container);
      expect(notices.length).toBeGreaterThan(0);
      for (const element of notices) expect(element).toHaveAttribute("data-slot", "detail-empty-state");
      truncated.unmount();

      const contracts = render(<ClientDetailContent {...baseProps} activeTab="contracts" notificationLogs={[]} />);
      const cards = slotted(contracts.container);
      expect(cards.length).toBeGreaterThan(0);
      for (const element of cards) expect(element).toHaveAttribute("data-slot", "detail-empty-state");
    });
  });
});

describe("service records tab: a load that has not succeeded is never an empty result (BJJ-434)", () => {
  const baseProps = {
    "data-component": "mobile_clients_detail-sheet_stack_detail-page_content",
    client,
    contractDocument: null,
    onTabChange: jest.fn(),
    onMessage: jest.fn(),
    onIssueContract: jest.fn(),
    onEdit: jest.fn(),
    onDelete: jest.fn(),
    onClientUpdated: jest.fn(),
  } as const;
  const lastRender = () => mockServiceRecordsRenders[mockServiceRecordsRenders.length - 1];

  beforeEach(() => {
    mockServiceRecordsRenders.length = 0;
    Object.assign(mockServiceRecordsQuery, {
      data: undefined, isError: false, isLoading: false, isPaused: false, isFetching: false,
    });
  });

  it("passes loading to the tab for a first load paused by the offline pause", () => {
    Object.assign(mockServiceRecordsQuery, { isPaused: true });
    render(<ClientDetailContent {...baseProps} activeTab="serviceRecords" />);

    expect(lastRender()).toEqual({ isLoading: true, isError: false });
  });

  it("does not hold the skeleton over cached data when a refetch is paused", () => {
    Object.assign(mockServiceRecordsQuery, { isPaused: true, data: { assignments: [] } });
    render(<ClientDetailContent {...baseProps} activeTab="serviceRecords" />);

    expect(lastRender()).toEqual({ isLoading: false, isError: false });
  });

  it("keeps a real first load as loading and a settled query as not loading", () => {
    Object.assign(mockServiceRecordsQuery, { isLoading: true });
    const loading = render(<ClientDetailContent {...baseProps} activeTab="serviceRecords" />);
    expect(lastRender()).toEqual({ isLoading: true, isError: false });
    loading.unmount();

    Object.assign(mockServiceRecordsQuery, { isLoading: false, data: { assignments: [] } });
    render(<ClientDetailContent {...baseProps} activeTab="serviceRecords" />);
    expect(lastRender()).toEqual({ isLoading: false, isError: false });
  });
});

describe("제공기록지 일정 변경 menu item", () => {
  const menuLabels = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
  // The backend only creates the service-record case once the booking is confirmed, so the schedule change
  // is offered for booking-confirmed clients only.
  const confirmedClient: Client = { ...client, serviceStatus: "waiting", bookingConfirmedAt: "2026-10-13T00:00:00.000Z" };
  const originalRandomUUID = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
  beforeAll(() => Object.defineProperty(crypto, "randomUUID", { configurable: true, value: randomUUID }));
  afterAll(() => {
    if (originalRandomUUID) Object.defineProperty(crypto, "randomUUID", originalRandomUUID);
    else Reflect.deleteProperty(crypto, "randomUUID");
  });

  beforeEach(() => {
    mockMessageBranchRole = "manager";
    mockMessageRole = "user";
  });
  afterEach(() => { mockMessageBranchRole = "manager"; mockMessageRole = "user"; });

  const firstLink = { caseId: "first", assignmentVersion: 3, activeRank: 1, serviceRecordUrl: "https://mobile.test/first", expiresAt: "", babyId: "baby-1" };
  const secondLink = { caseId: "second", assignmentVersion: 7, activeRank: 2, serviceRecordUrl: "https://mobile.test/second", expiresAt: "", babyId: "baby-2" };
  const firstTarget = { caseId: "first", assignmentVersion: 3 };
  const secondTarget = { caseId: "second", assignmentVersion: 7 };
  const reset = jest.mocked(resetServiceRecordLink);
  const overview = (secondEmployee: number) => ({
    assignments: [],
    cases: [firstLink, secondLink].map(({ caseId, activeRank, assignmentVersion, babyId }, index) => ({
      caseId, babyId, rank: activeRank, babyCount: 2, retired: false, status: "IN_PROGRESS",
      assignees: [], legacyName: null, totalSessions: 10, submittedSessions: 0,
      linkAssignments: [{ assignmentVersion, scheduleId: 51, employeeId: index === 0 ? 31 : secondEmployee }],
    })),
  });
  const openReset = async (user: ReturnType<typeof userEvent.setup>) => {
    renderDetail(null, confirmedClient);
    await user.click(screen.getByRole("button", { name: "고객 옵션" }));
    await user.click(screen.getByRole("menuitem", { name: "제공기록지 링크 재설정" }));
  };

  it("gives Back to the reset confirmation, then to the result after the same-render swap", async () => {
    const user = userEvent.setup();
    const confirm = () => screen.queryByRole("dialog", { name: "제공기록지 링크를 재설정하시겠습니까?" });
    const result = () => screen.queryByRole("dialog", { name: /제공기록지 링크가 재설정되었습니다/ });
    const open = async () => {
      await user.click(screen.getByRole("button", { name: "고객 옵션" }));
      await user.click(screen.getByRole("menuitem", { name: "제공기록지 링크 재설정" }));
    };
    const resetOverview = overview(31);
    jest.mocked(fetchClientServiceRecords)
      .mockResolvedValueOnce(resetOverview)
      .mockResolvedValueOnce(resetOverview)
      .mockResolvedValueOnce(resetOverview);
    let finish!: (response: Awaited<ReturnType<typeof resetServiceRecordLink>>) => void;
    reset.mockReset().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    renderDetail(null, confirmedClient);
    expect(backLayer("reset")).toEqual([false, expect.any(Function), { closeDisabled: false }]);
    expect(backLayer("resetResult")).toEqual([false, expect.any(Function)]);

    await open();
    expect(backLayer("reset")).toEqual([true, expect.any(Function), { closeDisabled: false }]);
    act(() => backLayer("reset")[1]());
    expect(backLayer("reset")[0]).toBe(false);
    expect(confirm()).not.toBeInTheDocument();
    expect(screen.getByRole("tablist")).toBeVisible();

    await open();
    await user.click(screen.getByRole("button", { name: "링크 재설정" }));
    expect(backLayer("reset")).toEqual([true, expect.any(Function), { closeDisabled: true }]);
    act(() => backLayer("reset")[1]());
    expect(confirm()).toBeVisible();
    await act(async () => finish({ kind: "group", employeeId: 31, members: [firstLink, secondLink] }));

    expect(backLayer("reset")[0]).toBe(false);
    expect(confirm()).not.toBeInTheDocument();
    expect(backLayer("resetResult")).toEqual([true, expect.any(Function)]);
    expect(result()).toBeVisible();
    act(() => backLayer("resetResult")[1]());
    expect(backLayer("resetResult")[0]).toBe(false);
    expect(result()).not.toBeInTheDocument();
    expect(screen.getByRole("tablist")).toBeVisible();
  });

  it("resets both babies, shows both URLs, and copies them in rank order", async () => {
    const user = userEvent.setup();
    jest.mocked(fetchClientServiceRecords).mockResolvedValueOnce(overview(31)).mockResolvedValueOnce(overview(31));
    mockInvalidateQueries.mockClear();
    reset.mockReset().mockResolvedValueOnce({ kind: "group", employeeId: 31, members: [secondLink, firstLink] });
    await openReset(user);
    await user.click(await screen.findByRole("button", { name: "링크 재설정" }));

    await screen.findByRole("button", { name: "링크 복사" });
    expect(reset.mock.calls).toEqual([[51, { employeeId: 31, members: [firstTarget, secondTarget] }, expect.stringMatching(/^[\da-f-]{36}$/i)]]);
    const fields = screen.getAllByRole("textbox", { name: /첫째|둘째/ });
    expect(fields[0]).toHaveAccessibleName("첫째");
    expect(fields[0]).toHaveValue(firstLink.serviceRecordUrl);
    expect(fields[1]).toHaveAccessibleName("둘째");
    expect(fields[1]).toHaveValue(secondLink.serviceRecordUrl);
    await user.click(screen.getByRole("button", { name: "링크 복사" }));
    expect(await navigator.clipboard.readText()).toBe(`첫째: ${firstLink.serviceRecordUrl}\n둘째: ${secondLink.serviceRecordUrl}`);
    expect(mockInvalidateQueries.mock.calls).toEqual([[{
      queryKey: ["service-records", "client-overview", confirmedClient.id],
    }]]);

  });

  describe("invalid individual reset links", () => {
    const invalidUrls = [
      { kind: "bundle", url: `https://mobile.test/service-record/efl_bundle__${"D".repeat(35)}` },
      { kind: "non-HTTP", url: "ftp://mobile.test/service-record/second" },
    ];
    let user: ReturnType<typeof userEvent.setup>;
    let writeText: jest.SpyInstance;

    beforeEach(() => {
      user = userEvent.setup();
      writeText = jest.spyOn(navigator.clipboard, "writeText");
      jest.mocked(toast).mockClear();
    });

    afterEach(() => writeText.mockRestore());

    const expectResetRefused = async () => {
      await waitFor(() => expect(toast).toHaveBeenCalledWith({
        variant: "destructive", description: "제공기록지 링크를 재설정하지 못했어요. 잠시 후 다시 시도해 주세요",
      }));
      expect(screen.queryByRole("dialog", { name: /제공기록지 링크가 재설정되었습니다/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "링크 복사" })).not.toBeInTheDocument();
      expect(writeText).not.toHaveBeenCalled();
    };

    it.each(invalidUrls)("rejects a $kind URL in a v1 household reset", async ({ url }) => {
      jest.mocked(fetchClientServiceRecords).mockResolvedValueOnce(overview(31)).mockResolvedValueOnce(overview(31));
      reset.mockReset().mockResolvedValueOnce({
        kind: "group", version: 1, employeeId: 31, members: [firstLink, { ...secondLink, serviceRecordUrl: url }],
      });

      await openReset(user);
      await user.click(await screen.findByRole("button", { name: "링크 재설정" }));

      expect(reset.mock.calls).toEqual([[51, { employeeId: 31, members: [firstTarget, secondTarget] }, expect.any(String)]]);
      await expectResetRefused();
    });

    it.each(invalidUrls)("rejects a $kind URL when resetting only the second baby", async ({ url }) => {
      const dates = { startDate: "2026-11-02", endDate: "2026-11-17" };
      const selectedOverview: ServiceRecordOverview = {
        ...overview(31),
        record: {
          ...dates, id: secondTarget.caseId, status: "IN_PROGRESS", totalSessions: 10, header: null,
          sessions: [], signatureDocs: [], completedAt: null, finalizationDueAt: null, finalizedAt: null,
          documentsCompletedAt: null, lastError: null,
        },
        assignments: [{
          ...dates, scheduleId: 51, replaced: false,
          employee: { id: 31, name: "테스트 관리사", phone: "" },
          link: { status: "sent", sentCount: 1, scheduledFor: null, lastSentAt: null, token: null },
          totalSessions: 10, header: null, sessions: [], signatureDoc: null,
        }],
      };
      jest.mocked(fetchClientServiceRecords).mockResolvedValueOnce(selectedOverview).mockResolvedValueOnce(selectedOverview);
      reset.mockReset().mockResolvedValueOnce({
        kind: "group", version: 1, employeeId: 31, members: [{ ...secondLink, serviceRecordUrl: url }],
      });

      const previousQuery = { ...mockServiceRecordsQuery };
      Object.assign(mockServiceRecordsQuery, {
        data: selectedOverview, isError: false, isLoading: false, isPaused: false, isFetching: false,
      });
      mockRenderServiceRecords = true;
      try {
        renderDetail(null, confirmedClient, "serviceRecords");
        await user.click(screen.getByRole("button", { name: "둘째 · 0/10회차" }));
        await user.click(screen.getByRole("button", { name: "제공기록지 링크 재설정" }));
        const confirmation = await screen.findByRole("dialog", { name: "둘째 아기 제공기록지 링크를 재설정하시겠습니까?" });
        await user.click(within(confirmation).getByRole("button", { name: "링크 재설정" }));

        expect(reset.mock.calls).toEqual([[51, { employeeId: 31, members: [secondTarget] }]]);
        await expectResetRefused();
      } finally {
        mockRenderServiceRecords = false;
        Object.assign(mockServiceRecordsQuery, previousQuery);
      }
    });
  });

  it("refreshes the overview after both caregiver resets finish and keeps the confirm dialog open on failure", async () => {
    const user = userEvent.setup();
    jest.mocked(fetchClientServiceRecords).mockResolvedValueOnce(overview(32)).mockResolvedValueOnce(overview(32));
    mockInvalidateQueries.mockClear();
    jest.mocked(toast).mockClear();
    let finishFirst!: () => void;
    const firstResponse = new Promise<Awaited<ReturnType<typeof resetServiceRecordLink>>>((resolve) => {
      finishFirst = () => resolve({ kind: "group", employeeId: 31, members: [firstLink] });
    });
    reset.mockReset()
      .mockReturnValueOnce(firstResponse)
      .mockRejectedValueOnce(new Error("second reset failed"));
    await openReset(user);
    await user.click(await screen.findByRole("button", { name: "링크 재설정" }));

    expect(reset).toHaveBeenCalledTimes(2);
    expect(mockInvalidateQueries).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();

    await act(async () => finishFirst());

    await waitFor(() => expect(toast).toHaveBeenCalledWith({
      variant: "destructive", description: "제공기록지 링크를 재설정하지 못했어요. 잠시 후 다시 시도해 주세요",
    }));
    expect(reset.mock.calls).toEqual([
      [51, { employeeId: 31, members: [firstTarget] }], [51, { employeeId: 32, members: [secondTarget] }],
    ]);
    expect(screen.getByRole("button", { name: "링크 재설정" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "링크 복사" })).not.toBeInTheDocument();
    expect(mockInvalidateQueries.mock.calls).toEqual([[{
      queryKey: ["service-records", "client-overview", confirmedClient.id],
    }]]);

    jest.mocked(fetchClientServiceRecords).mockResolvedValueOnce(overview(32));
    reset.mockResolvedValueOnce({ kind: "group", employeeId: 32, members: [secondLink] });
    await user.click(screen.getByRole("button", { name: "링크 재설정" }));
    expect(await screen.findByRole("button", { name: "링크 복사" })).toBeInTheDocument();
    expect(reset.mock.calls.slice(2)).toEqual([[51, { employeeId: 32, members: [secondTarget] }]]);
  });

  it("does not refresh the overview when there are no reset targets", async () => {
    jest.mocked(fetchClientServiceRecords).mockResolvedValueOnce({ assignments: [], cases: [] });
    mockInvalidateQueries.mockClear();
    jest.mocked(toast).mockClear();
    reset.mockReset();
    await openReset(userEvent.setup());

    expect(toast).toHaveBeenCalledWith({
      variant: "destructive", description: "현재 배정된 제공기록지를 선택해 주세요",
    });
    expect(reset).not.toHaveBeenCalled();
    expect(mockInvalidateQueries).not.toHaveBeenCalled();
  });

  it("does not refresh the overview when the overview read fails", async () => {
    jest.mocked(fetchClientServiceRecords).mockRejectedValueOnce(new Error("overview read failed"));
    mockInvalidateQueries.mockClear();
    jest.mocked(toast).mockClear();
    reset.mockReset();
    await openReset(userEvent.setup());

    expect(toast).toHaveBeenCalledWith({
      variant: "destructive", description: "제공기록지 링크를 재설정하지 못했어요. 잠시 후 다시 시도해 주세요",
    });
    expect(reset).not.toHaveBeenCalled();
    expect(mockInvalidateQueries).not.toHaveBeenCalled();
  });

  it("sits directly above 제공기록지 링크 재설정 for a branch manager", async () => {
    renderDetail(null, confirmedClient);
    await userEvent.setup().click(screen.getByRole("button", { name: "고객 옵션" }));

    const labels = menuLabels();
    expect(labels).not.toContain("서비스 일정 변경");
    const scheduleAt = labels.indexOf("제공기록지 일정 변경");
    expect(scheduleAt).toBeGreaterThan(-1);
    expect(labels[scheduleAt + 1]).toBe("제공기록지 링크 재설정");
    const item = screen.getByRole("menuitem", { name: "제공기록지 일정 변경" });
    expect(item).toHaveAttribute(
      "data-component",
      "mobile_clients_detail-sheet_stack_detail-page_content_header_menu_edit-service-record-schedule",
    );
  });

  it.each([
    ["a branch admin", "admin", "user"],
    ["an owner", "member", "owner"],
  ])("also shows for %s", async (_name, branchRole, role) => {
    mockMessageBranchRole = branchRole;
    mockMessageRole = role;
    renderDetail(null, confirmedClient);
    await userEvent.setup().click(screen.getByRole("button", { name: "고객 옵션" }));

    expect(menuLabels()).toContain("제공기록지 일정 변경");
  });

  it("is hidden, like the link reset, for anyone who cannot manage the branch", async () => {
    mockMessageBranchRole = "member";
    renderDetail(null, confirmedClient);
    await userEvent.setup().click(screen.getByRole("button", { name: "고객 옵션" }));

    expect(menuLabels()).not.toContain("서비스 일정 변경");
    expect(menuLabels()).not.toContain("제공기록지 일정 변경");
    expect(menuLabels()).not.toContain("제공기록지 링크 재설정");
  });

  it.each([
    ["pre_booking", { serviceStatus: "pre_booking" as const, bookingConfirmedAt: null }],
    ["no status yet", { serviceStatus: null, bookingConfirmedAt: null }],
  ])("is hidden for a 예약 전 client (%s) even for a branch manager", async (_name, overrides) => {
    renderDetail(null, { ...client, ...overrides });
    await userEvent.setup().click(screen.getByRole("button", { name: "고객 옵션" }));

    expect(menuLabels()).not.toContain("서비스 일정 변경");
    expect(menuLabels()).toContain("제공기록지 링크 재설정");
    expect(menuLabels()).not.toContain("제공기록지 일정 변경");
  });

  it("opens the sheet for this client and closes it again", async () => {
    const user = userEvent.setup();
    renderDetail(null, confirmedClient);
    expect(screen.queryByRole("dialog", { name: "제공기록지 일정 변경 시트" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "고객 옵션" }));
    await user.click(screen.getByRole("menuitem", { name: "제공기록지 일정 변경" }));

    const sheet = await screen.findByRole("dialog", { name: "제공기록지 일정 변경 시트" });
    expect(sheet).toHaveAttribute("data-client-id", String(confirmedClient.id));
    expect(sheet).toHaveAttribute("data-component", "mobile_clients_detail-sheet_stack_detail-page_content_service-record-schedule-sheet");
    expect(within(sheet).getByText(confirmedClient.name)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "시트 닫기" }));
    expect(screen.queryByRole("dialog", { name: "제공기록지 일정 변경 시트" })).not.toBeInTheDocument();
  });

  it("closes the sheet on save, confirms, and loads the stored client into the detail", async () => {
    const { fetchClient } = await import("@/hooks/useClients");
    const fresh = { ...confirmedClient, allowSaturdayService: true } as Client;
    jest.mocked(fetchClient).mockResolvedValue(fresh);
    const onClientUpdated = jest.fn();
    const user = userEvent.setup();
    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={confirmedClient}
        activeTab="basic"
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={onClientUpdated}
      />,
    );
    await user.click(screen.getByRole("button", { name: "고객 옵션" }));
    await user.click(screen.getByRole("menuitem", { name: "제공기록지 일정 변경" }));

    await user.click(await screen.findByRole("button", { name: "시트 저장됨" }));

    await waitFor(() => expect(onClientUpdated).toHaveBeenCalledWith(fresh));
    expect(fetchClient).toHaveBeenCalledWith(confirmedClient.id);
    expect(toast).toHaveBeenCalledWith({ variant: "success", description: "서비스 제공일정을 변경했어요." });
    expect(screen.queryByRole("dialog", { name: "제공기록지 일정 변경 시트" })).not.toBeInTheDocument();
  });

  it("keeps the save but asks for a refresh when the client cannot be reloaded", async () => {
    const { fetchClient } = await import("@/hooks/useClients");
    jest.mocked(fetchClient).mockRejectedValue(new Error("offline"));
    const onClientUpdated = jest.fn();
    const user = userEvent.setup();
    render(
      <ClientDetailContent
        data-component="mobile_clients_detail-sheet_stack_detail-page_content"
        client={confirmedClient}
        activeTab="basic"
        onTabChange={jest.fn()}
        onMessage={jest.fn()}
        onIssueContract={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onClientUpdated={onClientUpdated}
      />,
    );
    await user.click(screen.getByRole("button", { name: "고객 옵션" }));
    await user.click(screen.getByRole("menuitem", { name: "제공기록지 일정 변경" }));

    await user.click(await screen.findByRole("button", { name: "시트 저장됨" }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith({
      variant: "destructive",
      description: "저장했어요. 고객 정보를 다시 불러오지 못했으니 화면을 새로고침해 주세요",
    }));
    expect(onClientUpdated).not.toHaveBeenCalled();
  });
});
