import { render } from "@testing-library/react";

import type { Client } from "@/lib/client/types";

import { ClientDetailContent } from "../client-detail";

jest.mock("@/features/clients", () => ({
  useConfirmBooking: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ refetchQueries: jest.fn() }),
  useQuery: () => ({ data: undefined }),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({ data: { role: "user", branchRole: "manager" } }),
}));
jest.mock("@/hooks/useServiceRecords", () => ({
  useClientServiceRecords: () => ({ data: undefined, isError: false, isLoading: false }),
}));
jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
  useRetryMessageHistory: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useResendMessageTriggerJob: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("../client-service-records", () => ({ ClientServiceRecords: () => null }));

const baseClient: Client = {
  id: 1,
  name: "QA 고객",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: null,
  phone: null,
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
  breastPump: true,
  serviceStatus: "active",
  bookingConfirmedAt: null,
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
  badges: [
    { key: "service_status", status: "active", label: "진행중" },
    { key: "breast_pump", status: "breastPump", label: "유축기" },
  ],
};

const noticeSelector = '[data-slot="client-detail-notice"]';

function renderHeader(client: Client) {
  const { container } = render(
    <ClientDetailContent
      data-component="mobile_clients_detail-sheet_content"
      client={client}
      contractDocument={null}
      activeTab="basic"
      onTabChange={jest.fn()}
      onMessage={jest.fn()}
      onIssueContract={jest.fn()}
      onEdit={jest.fn()}
      onDelete={jest.fn()}
      onClientUpdated={jest.fn()}
    />,
  );
  const header = container.querySelector('[data-source-component="MobileDetailHeader"]');
  expect(header).toBeInTheDocument();
  return header;
}

it.each([false, true])("shows the notice alongside the badges (period mismatch: %s)", (servicePeriodMismatch) => {
  const header = renderHeader({ ...baseClient, serviceRecordOverdue: true, servicePeriodMismatch });

  const notice = header?.querySelector(noticeSelector);
  expect(notice).toHaveAttribute("role", "status");
  expect(notice?.textContent).toBe("제공기록지가 완료되지 않았습니다. 확인해 주세요");
  expect(notice?.querySelector("svg.lucide-triangle-alert")).toHaveAttribute("aria-hidden", "true");

  const badges = header?.querySelector('[data-component$="_title-group_badges"]');
  expect(badges).toHaveTextContent("진행중");
  expect(badges).toHaveTextContent("유축기");
});

it.each([
  { caseName: "false", client: { ...baseClient, serviceRecordOverdue: false } },
  { caseName: "absent", client: baseClient },
])("omits the notice when the overdue flag is $caseName", ({ client }) => {
  expect(renderHeader(client)?.querySelector(noticeSelector)).not.toBeInTheDocument();
});

const badgesSelector = '[data-component$="_title-group_badges"]';
const completedClient: Client = {
  ...baseClient,
  serviceStatus: "completed",
  badges: [{ key: "service_status", status: "completed", label: "완료" }],
};

it("shows 기록 미완료 in the orange header badge, not 완료, and keeps the notice", () => {
  const header = renderHeader({
    ...completedClient,
    serviceRecordOverdue: true,
    badges: [{ key: "service_status", status: "recordIncomplete", label: "기록 미완료", tone: "warning" }],
  });

  const badges = header?.querySelector(badgesSelector);
  expect(badges).toHaveTextContent("기록 미완료");
  expect(badges?.textContent).not.toMatch(/^완료/);
  expect(badges?.querySelector(".badge-mini")).toHaveClass("orange");
  expect(header?.querySelector(noticeSelector)?.textContent).toBe("제공기록지가 완료되지 않았습니다. 확인해 주세요");
});

it("shows 기록 미완료 in the header even when the badge list still says 완료", () => {
  const header = renderHeader({ ...completedClient, serviceRecordOverdue: true });

  const badges = header?.querySelector(badgesSelector);
  expect(badges).toHaveTextContent("기록 미완료");
  expect(badges?.querySelector(".badge-mini")).toHaveClass("orange");
  expect(header?.querySelector(noticeSelector)).toBeInTheDocument();
});

it.each([false, undefined])("shows 완료 in the green header badge when the overdue flag is %s", (serviceRecordOverdue) => {
  const header = renderHeader({ ...completedClient, serviceRecordOverdue });

  const badges = header?.querySelector(badgesSelector);
  expect(badges?.textContent).toBe("완료");
  expect(badges?.querySelector(".badge-mini")).toHaveClass("green");
  expect(header?.querySelector(noticeSelector)).not.toBeInTheDocument();
});
