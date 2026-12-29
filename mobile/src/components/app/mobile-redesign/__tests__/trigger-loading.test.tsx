import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";

import type { MessageTriggerRule } from "@/features/message-triggers/types";
import { fetchAllMessageLogs } from "@/lib/messages/logs";
import { messageRuleGroupsApi } from "@/services/api";

import { MessageTriggerEditor } from "../MessageTriggerEditor";
import { MessageTriggerList } from "../MessageTriggerList";

let mockPending = false;
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({ data: { branchId: "qa-branch", role: "owner" } }) }));
jest.mock("@/services/api", () => ({ settingsApi: { getMessageAutomationConfig: jest.fn() }, messageRuleGroupsApi: { list: jest.fn(), update: jest.fn() } }));
jest.mock("@/lib/messages/logs", () => ({ fetchAllMessageLogs: jest.fn() }));
jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
  useUpdateMessageTriggerRule: () => ({ isPending: mockPending, mutate: jest.fn(), mutateAsync: jest.fn() }),
  useDeleteMessageTriggerRule: () => ({ isPending: false, mutateAsync: jest.fn() }),
  useUpdateMessageTriggerRuleBranchActivation: () => ({ isPending: false, mutate: jest.fn() }),
  useMessageTriggerTemplates: () => ({ isLoading: false, data: [{ key: "SERVICE_INFO", name: "서비스 안내", allowedEventTypes: ["SERVICE_START"], allowedRecipientTypes: ["CLIENT"], requiredVariables: [], providers: { sms: { templateKey: "SERVICE_INFO" } } }] }),
}));

const rule: MessageTriggerRule = {
  id: "qa-rule", branchId: "qa-branch", name: "QA 안내 규칙", isActive: true, eventType: "SERVICE_START", offsetType: "BEFORE_DAYS", offsetDays: 1,
  recipientType: "CLIENT", templateKey: "SERVICE_INFO", targetClientStatus: "all", retryOnFailure: true,
  createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", sendTime: "09:00",
};

it("shows only the centered spinner while the trigger editor saves", () => {
  mockPending = true;
  const client = new QueryClient();
  const view = render(<QueryClientProvider client={client}>
    <MessageTriggerEditor data-component="mobile_messages_automation_editor" rule={rule} onClose={jest.fn()} />
  </QueryClientProvider>);
  const button = screen.getByRole("button", { name: "저장 중" });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button.querySelector('[data-slot="button-idle"]')).toHaveAttribute("aria-hidden", "true");
  expect(button.querySelector('[data-slot="button-idle"]')).toHaveClass("contents", "invisible");
  expect(button.querySelector('[data-slot="button-idle"]')).toHaveTextContent("규칙 저장");
  expect(button.querySelector('[data-slot="button-spinner"]')).toBeInTheDocument();
  view.unmount();
  client.clear();
});

it("keeps the trigger count slot and timing visible while the count resolves", async () => {
  mockPending = false;
  jest.mocked(messageRuleGroupsApi.list).mockResolvedValue({ groups: [], standaloneRules: [rule] });
  const now = new Date();
  const monthLabel = new Intl.DateTimeFormat("ko-KR", { month: "numeric" }).format(now);
  const log = {
    id: 1,
    templateKey: rule.templateKey,
    status: "sent",
    createdAt: now.toISOString(),
    ruleId: rule.id,
    ruleName: rule.name,
    eventType: rule.eventType,
  };
  let resolveLogs!: (logs: (typeof log)[]) => void;
  jest.mocked(fetchAllMessageLogs).mockReturnValueOnce(new Promise<typeof log[]>((resolve) => {
    resolveLogs = resolve;
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}>
    <MessageTriggerList data-component="mobile_messages_automation_list" canManage onEdit={jest.fn()} />
  </QueryClientProvider>);
  const heading = screen.getByRole("heading", { name: "자동 전송" });
  expect(heading).toBeVisible();

  const countSlot = await screen.findByRole("status", { name: "발송 건수 집계 중" });
  const countComponent = "mobile_messages_automation_list_item-qa-rule_copy_subtitle_count";
  expect(countSlot.tagName).toBe("SPAN");
  expect(countSlot).toHaveAttribute("data-component", countComponent);
  expect(countSlot).toHaveClass("flex", "min-h-[calc(0.95rem*var(--glint-ui-scale,1))]");
  const countSlotClass = countSlot.className;
  const placeholder = countSlot.querySelector('[data-source-component="ListCountSkeleton"]');
  expect(placeholder).toBeVisible();
  expect(placeholder).toHaveAttribute("data-component", `${countComponent}_loading`);
  expect(countSlot.textContent).toBe("");
  expect(countSlot.querySelector('[data-slot="spinner"]')).not.toBeInTheDocument();

  const timingLabel = "서비스 시작 1일 전 09:00 (한국 시간) · 고객 · SMS";
  const timing = screen.getByText(timingLabel);
  expect(timing).toBeVisible();
  expect(countSlot.parentElement).toContainElement(timing);

  resolveLogs([log]);
  expect(await screen.findByText(`${monthLabel} 1건`)).toBe(countSlot);
  expect(countSlot).toBeVisible();
  expect(countSlot).toHaveAttribute("class", countSlotClass);
  expect(countSlot).not.toHaveAttribute("aria-label");
  expect(screen.queryByRole("status", { name: "발송 건수 집계 중" })).not.toBeInTheDocument();
  expect(placeholder).not.toBeInTheDocument();
  expect(screen.getByText(timingLabel)).toBe(timing);
  expect(timing).toBeVisible();
  expect(screen.getByRole("heading", { name: "자동 전송" })).toBe(heading);
  view.unmount();
  client.clear();
});
