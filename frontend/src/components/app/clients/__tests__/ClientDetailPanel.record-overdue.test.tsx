import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, within } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { ClientDetailPanel } from "../ClientDetailPanel";

jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({ data: { role: "owner" } }) }));
jest.mock("@/hooks/useVoucherData", () => ({
  useVoucherYears: () => ({ data: [] }),
  useVoucherPriceInfos: () => ({ data: [] }),
}));
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useClient: () => ({}),
  useConfirmBooking: () => ({ isPending: false, mutateAsync: jest.fn() }),
}));
jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
  useClientMessageHistory: () => ({ items: [] }),
  useClientUpcomingMessageTriggerJobs: () => ({ items: [] }),
  useRetryMessageHistory: () => ({ isPending: false }),
  useResendMessageTriggerJob: () => ({ isPending: false }),
}));
jest.mock("@/features/service-records/hooks/use-service-records", () => ({
  useClientServiceRecords: () => ({}),
  useClientServiceRecordRevisionHistory: () => ({}),
  useRetryServiceRecordDocument: () => ({ isPending: false }),
}));
jest.mock("@/services/api", () => ({
  eformsignApi: {
    getDocumentsByClientId: jest.fn().mockResolvedValue([]),
    getLinkConfirmations: jest.fn().mockResolvedValue([]),
  },
}));
jest.mock("@/components/app/clients/ClientServiceRecordsTab", () => ({ ClientServiceRecordsTab: () => null }));

const client: Client = {
  id: 1, name: "QA-고객", birthday: null, dueDate: null, birthDate: null,
  address: null, phone: null, primaryEmployee: null, secondaryEmployee: null,
  type: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
  startDate: null, endDate: null, careCenter: false, voucherClient: false,
  breastPump: false, serviceStatus: "active", bookingConfirmedAt: null,
  eDocId: null, hasSigned: false, documentStatus: null,
  badges: [{ key: "service_status", label: "진행중", status: "active", tone: "primary", priority: 1 }],
};
const noticeSlot = '[data-slot="panel-notice"]';

function renderPanel(client: Client) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ClientDetailPanel client={client} trailing={null} />
    </QueryClientProvider>,
  );
}

it.each([false, true])("shows the warning and keeps the header badge with period mismatch %s", (servicePeriodMismatch) => {
  const { container } = renderPanel({ ...client, servicePeriodMismatch, serviceRecordOverdue: true });

  const header = container.querySelector<HTMLElement>('[data-slot="detail-panel-header"]')!;
  const notice = within(header).getByRole("status");
  expect(notice).toHaveAttribute("data-slot", "panel-notice");
  expect(notice).toHaveTextContent("제공기록지가 완료되지 않았습니다. 확인해 주세요");
  expect(notice).toHaveAttribute("data-tone", "warning");
  expect(notice.querySelector("svg.lucide-triangle-alert")).toHaveAttribute("aria-hidden", "true");
  expect(within(header).getByText("진행중")).toHaveAttribute("data-slot", "status-badge");
});

it.each([
  { name: "false", row: { ...client, serviceRecordOverdue: false } },
  { name: "absent", row: client },
])("does not render a notice when the flag is $name", ({ row }) => {
  const { container } = renderPanel(row);
  expect(container.querySelector(noticeSlot)).not.toBeInTheDocument();
});
