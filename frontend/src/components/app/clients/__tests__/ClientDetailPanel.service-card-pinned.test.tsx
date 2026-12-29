import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";

import { t } from "@/lib/i18n/translations";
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
jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => {
  const query = { items: [], data: { pages: [] }, isLoading: false, isError: false };
  return {
    useClientMessageHistory: () => query,
    useClientUpcomingMessageTriggerJobs: () => query,
    useRetryMessageHistory: () => ({ isPending: false }),
    useResendMessageTriggerJob: () => ({ isPending: false }),
  };
});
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
  breastPump: false, serviceStatus: null, bookingConfirmedAt: null,
  eDocId: null, hasSigned: false, documentStatus: null,
};
// Session-cut prices would stack to two lines in the default panel.
const cutClient: Client = {
  ...client, duration: 14, originalDuration: 15,
  fullPrice: "900,000", originalFullPrice: "1,000,000",
  grant: "100,000", originalGrant: "200,000",
  actualPrice: "800,000", originalActualPrice: "900,000",
};

const PREFIX = "desktop_dashboard_client-detail_panel";
const GRID = `${PREFIX}_content_basic_grid`;

function renderPanel(layout: "desktop" | "mobile", options: { stableGeometry?: boolean; client?: Client } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClientDetailPanel
        client={options.client ?? client}
        trailing={null}
        layout={layout}
        stableGeometry={options.stableGeometry}
        dataComponentPrefix={PREFIX}
      />
    </QueryClientProvider>,
  );
  const part = (name: string) => view.container.querySelector(`[data-component="${name}"]`) as HTMLElement;
  return { view, queryClient, card: part(`${GRID}_service-card`), body: part(`${GRID}_service-card_body`), part };
}

describe("ClientDetailPanel service card sizing", () => {
  it("pins the service card and fixes every row to one scrolling line only when the dashboard opts in", () => {
    const { card, body, view, queryClient, part } = renderPanel("desktop", { stableGeometry: true, client: cutClient });
    // One column below md: nothing is placed, contained or scrolled unless it is `md:`-scoped, so the
    // compact grid cannot grow an implicit second column or squeeze a value beside a long label.
    const grid = part(GRID);
    expect(grid).toHaveClass("grid-cols-1", "md:grid-cols-2");
    expect(grid).not.toHaveClass("grid-cols-2");
    expect(part(`${GRID}_client-card`)).toHaveClass("md:col-start-1", "md:row-start-1", "md:row-end-3");
    expect(part(`${GRID}_employee-card`)).toHaveClass("md:col-start-1", "md:row-start-3", "md:row-end-5");
    expect(card).toHaveClass("md:col-start-2", "md:row-start-1", "md:row-end-5", "md:min-h-0", "md:[contain:size]");
    expect(body).toHaveClass("block", "md:min-h-0", "md:overflow-y-auto");
    for (const node of [part(`${GRID}_client-card`), part(`${GRID}_employee-card`), card, body]) {
      for (const cls of Array.from(node.classList)) {
        expect(cls).not.toMatch(/^(col-start|row-start|row-end|\[contain:size\]|min-h-0|overflow-y-auto|grid-rows)/);
      }
    }
    expect(card).not.toHaveClass("content-start");
    const rows = view.container.querySelectorAll(`[data-component^="${GRID}_"][data-source-component="InfoRow"]`);
    expect(rows).toHaveLength(17);
    for (const row of rows) expect(row).toHaveClass("h-[calc(44px*var(--glint-ui-scale,1))]", "items-center");
    // A cut price keeps one line instead of stacking and moving the rows after it.
    const fullPrice = view.container.querySelector(`[data-component="${GRID}_service-card_full-price_value_session-cut"]`) as HTMLElement;
    expect(fullPrice).toHaveTextContent("1,000,000원");
    expect(fullPrice).not.toHaveClass("flex-col");
    expect(fullPrice.closest(".overflow-x-auto")).not.toBeNull();
    queryClient.clear();
  });

  it.each(["desktop", "mobile"] as const)("leaves the default %s panel at its natural size", (layout) => {
    const { card, body, view, queryClient, part } = renderPanel(layout, { client: cutClient });
    expect(card).toHaveClass("content-start");
    expect(card).not.toHaveClass("[contain:size]", "md:[contain:size]");
    expect(part(GRID)).not.toHaveClass("md:grid-cols-2");
    expect(body).not.toHaveClass("overflow-y-auto");
    const rows = view.container.querySelectorAll(`[data-component^="${GRID}_"][data-source-component="InfoRow"]`);
    for (const row of rows) expect(row).not.toHaveClass("h-[calc(44px*var(--glint-ui-scale,1))]");
    expect(view.container.querySelector(`[data-component="${GRID}_service-card_full-price_value_session-cut"]`)).toHaveClass("flex-col");
    expect(view.container.querySelector(`[data-component="${PREFIX}_header_confirm-booking_slot"]`)).not.toBeInTheDocument();
    queryClient.clear();
  });

  it("keeps long labels, a secondary-provider phone and discounted prices in the compact dashboard grid", () => {
    const longClient: Client = {
      ...cutClient,
      address: "서울특별시 아주길고긴구 아주길고긴로 1234번길 56-78 아주긴건물이름동 1203호",
      primaryEmployee: { id: 1, name: "주 관리사", phone: "01011112222" },
      secondaryEmployee: { id: 2, name: "보조 관리사", phone: "01033334444" },
    } as Client;
    const { view, queryClient } = renderPanel("desktop", { stableGeometry: true, client: longClient });
    const phoneRow = screen.getByText(t("ko", "clients.form.secondary-employee-phone")).closest('[data-source-component="InfoRow"]') as HTMLElement;
    expect(phoneRow).toHaveClass("h-[calc(44px*var(--glint-ui-scale,1))]");
    // The label also scrolls on its own axis; the value is the last scrolling box in the row.
    expect(Array.from(phoneRow.querySelectorAll(".overflow-x-auto")).at(-1)).toHaveTextContent("010-3333-4444");
    expect(view.container).toHaveTextContent(t("ko", "clients.form.secondary-employee-phone"));
    expect(view.container).toHaveTextContent("010-3333-4444");
    expect(view.container).toHaveTextContent("1203호");
    expect(view.container).toHaveTextContent("1,000,000원");
    expect(view.container).toHaveTextContent("800,000원");
    queryClient.clear();
  });
});
