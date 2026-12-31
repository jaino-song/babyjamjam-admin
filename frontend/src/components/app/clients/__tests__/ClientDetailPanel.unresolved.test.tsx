import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useMemo } from "react";

import type { Client } from "@/lib/client/types";
import { t } from "@/lib/i18n/translations";

import { ClientDetailPanel } from "../ClientDetailPanel";

jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({ data: { role: "owner" } }) }));
jest.mock("@/hooks/useVoucherData", () => ({
  useVoucherYears: () => ({ data: [] }),
  useVoucherPriceInfos: () => ({ data: [] }),
}));
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useClient: jest.fn(() => ({})),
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

import { eformsignApi } from "@/services/api";
import { useClient } from "@/features/clients/hooks/use-clients";

const base: Client = {
  id: 99, name: "연결 고객", birthday: null, dueDate: null, birthDate: null,
  address: "서울시 어딘가 아주 긴 주소 123-45 상세주소 호수", phone: "01012345678",
  primaryEmployee: null, secondaryEmployee: null,
  type: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
  startDate: "2026-07-01", endDate: "2026-07-15", careCenter: false, voucherClient: false,
  breastPump: false, serviceStatus: null, bookingConfirmedAt: null,
  eDocId: null, hasSigned: false, documentStatus: null,
};

const PREFIX = "desktop_dashboard_client-detail_panel";
const GRID = `${PREFIX}_content_basic_grid`;
const onRetry = jest.fn();

type Props = Partial<Parameters<typeof ClientDetailPanel>[0]>;

function Harness(props: Props) {
  const queryClient = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }), []);
  return (
    <QueryClientProvider client={queryClient}>
      <ClientDetailPanel
        client={null}
        trailing={<button type="button" data-component={`${PREFIX}_menu`} aria-label="고객 상세 메뉴" />}
        stableGeometry
        dataComponentPrefix={PREFIX}
        idPrefix="dashboard-client-detail"
        tabsAriaLabel="고객 상세 정보"
        {...props}
      />
    </QueryClientProvider>
  );
}

const unresolved = (state: "pending" | "error" | "denied" | "missing", isRetrying = false) =>
  ({ state, clientId: 99, onRetry, isRetrying });
const part = (container: HTMLElement, name: string) =>
  container.querySelector(`[data-component="${name}"]`) as HTMLElement;

beforeEach(() => jest.clearAllMocks());

describe("ClientDetailPanel for a requested client that is not available yet", () => {
  it("keeps every label and waits on the values alone, with tabs locked and no client call", () => {
    const { container } = render(<Harness unresolved={unresolved("pending")} />);

    for (const tab of ["기본 정보", "계약서 정보", "알림 발송", "제공기록지"]) {
      expect(screen.getByRole("tab", { name: tab })).toHaveAttribute("aria-disabled", "true");
    }
    for (const key of ["name", "phone", "address", "primary-employee", "voucher-type", "start-date", "actual-price"]) {
      expect(within(container).getByText(t("ko", `clients.form.${key}`))).toBeInTheDocument();
    }
    expect(part(container, PREFIX)).toHaveTextContent("고객 정보");
    expect(part(container, `${PREFIX}_header_avatar`)).toHaveAttribute("data-slot", "skeleton");
    expect(part(container, `${PREFIX}_header_status-skeleton`)).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(15);
    // Locked: no booking action, no contract lookup for an id that does not exist yet.
    expect(screen.queryByRole("button", { name: "예약 확정" })).not.toBeInTheDocument();
    expect(part(container, `${PREFIX}_header_confirm-booking_slot`)).toBeEmptyDOMElement();
    expect(eformsignApi.getDocumentsByClientId).not.toHaveBeenCalled();
    expect(eformsignApi.getLinkConfirmations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "알림 발송" }));
    expect(screen.getByRole("tab", { name: "기본 정보" })).toHaveAttribute("aria-selected", "true");
    expect(useClient).not.toHaveBeenCalledWith(99);
  });

  it("keeps the same frame, rows and booking slot DOM when the client resolves", () => {
    const { container, rerender } = render(<Harness unresolved={unresolved("pending")} />);
    expect(part(container, `${PREFIX}_header_confirm-booking_slot`)).toHaveClass("h-9");
    const names = [
      PREFIX, `${PREFIX}_header`, `${PREFIX}_tabs`, `${PREFIX}_main_scroll-content`,
      `${PREFIX}_content`, `${PREFIX}_content-track`, `${PREFIX}_content_panel`, GRID,
      `${GRID}_client-card`, `${GRID}_service-card`, `${GRID}_service-card_body`,
      `${GRID}_client-card_row`, `${GRID}_service-card_row`,
      `${PREFIX}_header_confirm-booking_slot`, `${PREFIX}_menu`,
    ];
    const before = names.map((name) => part(container, name));
    before.forEach((node, index) => expect([names[index], node instanceof HTMLElement]).toEqual([names[index], true]));
    const tabList = screen.getByRole("tablist");
    const label = screen.getAllByText(t("ko", "clients.form.phone"))[0];

    rerender(<Harness client={base} />);

    names.forEach((name, index) => expect(part(container, name)).toBe(before[index]));
    expect(screen.getByRole("tablist")).toBe(tabList);
    expect(screen.getAllByText(t("ko", "clients.form.phone"))[0]).toBe(label);
    expect(container.querySelector('[data-component$="_value-skeleton"], [data-component$="-skeleton"]')).not.toBeInTheDocument();
    expect(part(container, `${PREFIX}_header_avatar`)).not.toHaveAttribute("data-slot", "skeleton");
    expect(part(container, PREFIX)).toHaveTextContent("연결 고객");
    expect(screen.getByRole("tab", { name: "계약서 정보" })).not.toHaveAttribute("aria-disabled", "true");
    // The reserved slot now holds the action, with the same box: the slot already has the width and
    // the height of the button it receives, so nothing in the header changes size.
    const slot = part(container, `${PREFIX}_header_confirm-booking_slot`);
    const button = within(slot).getByRole("button", { name: "예약 확정" });
    expect(slot).toHaveClass("h-9", "w-[calc(132px*var(--glint-ui-scale,1))]");
    expect(button).toHaveClass("h-9");
  });

  it("keeps the className of every frame part when the client resolves, so no margin or size can slip into the resolved frame", () => {
    const { container, rerender } = render(<Harness unresolved={unresolved("pending")} />);
    const names = [
      PREFIX, `${PREFIX}_header`, `${PREFIX}_tabs`, `${PREFIX}_main`, `${PREFIX}_main_scroll-content`,
      `${PREFIX}_content`, `${PREFIX}_content-track`, `${PREFIX}_content_panel`, GRID,
      `${GRID}_client-card`, `${GRID}_service-card`, `${GRID}_service-card_body`,
      `${PREFIX}_header_confirm-booking_slot`, `${PREFIX}_header_title-group`,
    ];
    const classes = (name: string) => part(container, name)?.className;
    const before = names.map(classes);
    before.forEach((value, index) => expect([names[index], typeof value]).toEqual([names[index], "string"]));

    rerender(<Harness client={base} />);

    names.forEach((name, index) => expect([name, classes(name)]).toEqual([name, before[index]]));
  });

  describe("record-overdue notice", () => {
    const OVERDUE = "제공기록지가 완료되지 않았습니다. 확인해 주세요";
    const titleGroup = (container: HTMLElement) => part(container, `${PREFIX}_header_title-group`);

    it("appears on the subtitle's line when the client resolves, so the header takes no new row", () => {
      const { container, rerender } = render(<Harness unresolved={unresolved("pending")} />);
      const group = titleGroup(container);
      expect(group.querySelector('[data-slot="panel-notice"]')).toBeNull();
      expect(group.children).toHaveLength(2);

      rerender(<Harness client={{ ...base, serviceRecordOverdue: true }} />);

      expect(titleGroup(container)).toBe(group);
      // Title row + one subtitle line, exactly as before the notice.
      expect(group.children).toHaveLength(2);
      const row = part(container, `${PREFIX}_header_title-group_subtitle-row`);
      expect(row).toBe(group.lastElementChild);
      const notice = within(row).getByRole("status");
      expect(notice).toHaveTextContent(OVERDUE);
      expect(notice).toHaveAttribute("data-slot", "panel-notice");
      expect(notice).toHaveAttribute("data-component", `${PREFIX}_header_title-group_subtitle-row_notice`);
      expect(notice.querySelector("svg")).not.toBeNull();
      expect(notice.previousElementSibling).toBe(part(container, `${PREFIX}_header_title-group_subtitle-row_subtitle`));
      expect(notice.previousElementSibling).toHaveTextContent(/\S/);
      // The long text is cut visually, never removed.
      expect(within(notice).getByText(OVERDUE)).toHaveClass("truncate");
      expect(within(notice).getByText(OVERDUE)).toHaveAttribute("title", OVERDUE);
    });

    it("reserves nothing for a client without it: the same row, with the subtitle alone in it", () => {
      const { container } = render(<Harness client={base} />);
      expect(container.querySelector('[data-slot="panel-notice"]')).toBeNull();
      const row = container.querySelector('[data-slot="panel-subtitle-row"]') as HTMLElement;
      expect(row).toBe(part(container, `${PREFIX}_header_title-group_subtitle-row`));
      expect(row.children).toHaveLength(1);
      expect(row.children[0]).toBe(part(container, `${PREFIX}_header_title-group_subtitle-row_subtitle`));
      expect(titleGroup(container).children).toHaveLength(2);
    });

    it("shows the contract mismatch notice instead when both apply", () => {
      const mismatch = { key: "contract_info_mismatch", status: "review", label: "정보 불일치", tone: "warning", priority: 5 } as const;
      const { container } = render(<Harness client={{ ...base, serviceRecordOverdue: true, badges: [mismatch] }} />);
      const row = part(container, `${PREFIX}_header_title-group_subtitle-row`);
      expect(within(row).getAllByRole("status")).toHaveLength(1);
      expect(row).toHaveTextContent("계약서가 완료된 상태라 변경된 정보를 반영하지 못했어요");
      expect(row).not.toHaveTextContent(OVERDUE);
    });
  });

  describe("reserved label and tab widths", () => {
    const widthEm = (node: HTMLElement) => Number(/^(\d+(?:\.\d+)?)em$/.exec(node.style.width)?.[1]);

    it("gives every row label a fixed em width wide enough for its Korean text, the same pending and resolved", () => {
      const { container, rerender } = render(<Harness unresolved={unresolved("pending")} />);
      const labels = () => Array.from(container.querySelectorAll('[data-source-component="InfoRow"] > span:first-child')) as HTMLElement[];
      const pending = labels().map((label) => [label.textContent, label.style.width]);
      expect(pending).toHaveLength(17);
      for (const label of labels()) {
        expect(label).toHaveClass("shrink-0", "box-border", "max-w-[48%]", "overflow-x-auto", "whitespace-nowrap");
        // At least one em per non-space Korean character, so the width never depends on the font.
        const glyphs = (label.textContent ?? "").replace(/\s/g, "").length;
        expect(widthEm(label)).toBeGreaterThanOrEqual(glyphs);
      }
      expect(widthEm(within(container).getByText("보조 담당 인력 연락처"))).toBeGreaterThanOrEqual(10.2);

      rerender(<Harness client={base} />);

      expect(labels().map((label) => [label.textContent, label.style.width])).toEqual(pending);
    });

    it("keeps each tab button at one reserved width that holds its text beside its own padding, without shrinking", () => {
      const { rerender } = render(<Harness unresolved={unresolved("pending")} />);
      const tabs = () => screen.getAllByRole("tab");
      const widths = tabs().map((tab) => tab.style.width);
      expect(widths[0]).toBe("4.9em");
      expect(new Set(widths).size).toBe(3);
      for (const tab of tabs()) expect(tab).toHaveClass("shrink-0", "box-content", "whitespace-nowrap");
      // The reserved widths can exceed a narrow panel, which clips them: the tablist scrolls itself
      // (without a scrollbar that would add height) so every tab stays reachable.
      expect(screen.getByRole("tablist")).toHaveClass("max-w-full", "overflow-x-auto", "overflow-y-hidden", "scrollbar-hide");

      rerender(<Harness client={base} />);

      expect(tabs().map((tab) => tab.style.width)).toEqual(widths);
    });
  });

  describe("fixed line boxes", () => {
    const GROUP = `${PREFIX}_header_title-group`;
    const lines = (container: HTMLElement) => ({
      titleRow: part(container, `${GROUP}_title-row`),
      subtitleRow: part(container, `${GROUP}_subtitle-row`),
      subtitle: part(container, `${GROUP}_subtitle-row_subtitle`),
    });

    it("never wraps the title row and gives it, the subtitle row and the subtitle one fixed height", () => {
      const { container } = render(<Harness unresolved={unresolved("pending")} />);
      const { titleRow, subtitleRow, subtitle } = lines(container);
      expect(titleRow).toHaveClass("flex-nowrap", "h-[calc(26px*var(--glint-ui-scale,1))]", "overflow-x-auto");
      expect(titleRow).not.toHaveClass("flex-wrap");
      expect(subtitleRow).toHaveClass("h-[calc(21px*var(--glint-ui-scale,1))]");
      expect(subtitle).toHaveClass("h-[calc(21px*var(--glint-ui-scale,1))]", "leading-[calc(21px*var(--glint-ui-scale,1))]", "truncate");
    });

    it.each([
      ["a client with badges, a subtitle and a notice", { ...base, type: "일반", duration: 20, serviceRecordOverdue: true }],
      ["a client without a subtitle or notice", base],
    ])("keeps every line wrapper and its classes identical from pending to resolved for %s", (_label, client) => {
      const { container, rerender } = render(<Harness unresolved={unresolved("pending")} />);
      const before = lines(container);
      // The subtitle itself only swaps shrink-0/truncate beside a notice; the wrappers must not change.
      const wrapperClasses = [before.titleRow, before.subtitleRow].map((node) => node.className);
      const heading = part(container, `${GROUP}_title-row_title`);
      const headingClass = heading.className.replace(/\bw-36\b|\bw-full\b|max-w-full/g, "").trim();

      rerender(<Harness client={client} />);

      const after = lines(container);
      expect(after.titleRow).toBe(before.titleRow);
      expect(after.subtitleRow).toBe(before.subtitleRow);
      expect(after.subtitle).toBe(before.subtitle);
      expect([after.titleRow, after.subtitleRow].map((node) => node.className)).toEqual(wrapperClasses);
      expect(part(container, `${GROUP}_title-row_title`).className.replace(/\bw-36\b|\bw-full\b|max-w-full/g, "").trim()).toBe(headingClass);
    });

    it("centers the pending subtitle skeleton in the fixed line, and puts value text and skeleton in one line box", () => {
      const { container, rerender } = render(<Harness unresolved={unresolved("pending")} />);
      expect(part(container, `${GROUP}_subtitle-row_subtitle_skeleton`)).toHaveClass("my-[calc(3.5px*var(--glint-ui-scale,1))]");
      const skeleton = container.querySelector(`[data-component="${GRID}_client-card_phone_value-skeleton"]`) as HTMLElement;
      const pendingLine = skeleton.parentElement as HTMLElement;
      const row = pendingLine.closest('[data-source-component="InfoRow"]') as HTMLElement;
      expect(pendingLine).toHaveClass("h-[calc(21px*var(--glint-ui-scale,1))]", "leading-[calc(21px*var(--glint-ui-scale,1))]", "items-center");
      const valueSlot = pendingLine.parentElement as HTMLElement;

      rerender(<Harness client={base} />);

      const resolvedRow = screen.getAllByText(t("ko", "clients.form.phone"))[0].closest('[data-source-component="InfoRow"]') as HTMLElement;
      expect(resolvedRow).toBe(row);
      expect(valueSlot.firstElementChild).toHaveClass("h-[calc(21px*var(--glint-ui-scale,1))]", "leading-[calc(21px*var(--glint-ui-scale,1))]", "overflow-x-auto");
    });

    it("names the subtitle's session-cut value under its row so the owner path stays whole", () => {
      const cut = { ...base, type: "일반", duration: 14, originalDuration: 15 } as Client;
      const { container } = render(<Harness client={cut} />);
      const value = part(container, `${GROUP}_subtitle-row_subtitle_session-cut`);
      expect(value).toBeInTheDocument();
      expect(part(container, `${GROUP}_subtitle-row_subtitle`)).toContainElement(value);
      expect(container.querySelector(`[data-component^="${GROUP}_subtitle_"]`)).toBeNull();
    });
  });

  it("names the denial and the failure under the detail's scroll content", () => {
    for (const [state, suffix] of [["denied", "denied"], ["missing", "missing"], ["error", "load-error"]] as const) {
      const { container, unmount } = render(<Harness unresolved={unresolved(state)} />);
      const scroll = part(container, `${PREFIX}_main_scroll-content`);
      const node = part(container, `${PREFIX}_main_scroll-content_${suffix}`);
      expect(node).toBeInTheDocument();
      expect(scroll).toContainElement(node);
      expect(part(container, `${PREFIX}_${suffix}`)).toBeNull();
      unmount();
    }
  });

  it("keeps the booking slot reserved for a client with nothing to confirm", () => {
    const { container } = render(<Harness client={{ ...base, bookingConfirmedAt: "2026-06-01T00:00:00Z" }} />);
    expect(part(container, `${PREFIX}_header_confirm-booking_slot`)).toBeEmptyDOMElement();
    expect(part(container, `${PREFIX}_header_confirm-booking_slot`)).toHaveClass("h-9", "w-[calc(132px*var(--glint-ui-scale,1))]");
  });

  it("scrolls a long address sideways in a one-line row instead of wrapping and resizing the card", () => {
    const { container } = render(<Harness client={base} />);
    const row = screen.getByText(t("ko", "clients.form.address")).closest('[data-source-component="InfoRow"]') as HTMLElement;
    expect(row).toHaveClass("h-[calc(44px*var(--glint-ui-scale,1))]");
    const value = within(row).getByText(base.address as string);
    expect(value).toHaveClass("whitespace-nowrap");
    expect(value.parentElement).toHaveClass("overflow-x-auto");
    // The card's own track is pinned to its width, so the unwrapped address cannot widen the body.
    expect(part(container, `${GRID}_client-card`)).toHaveClass("min-w-0", "grid-cols-[minmax(0,1fr)]");
  });

  it.each([1, 2] as const)("pins every info card's own track to its width with %i basic-info column(s)", (columns) => {
    const { container } = render(<Harness client={base} basicInfoColumns={columns} />);
    for (const card of ["client-card", "employee-card", "service-card"]) {
      expect([card, part(container, `${GRID}_${card}`)]).toEqual([card, expect.any(HTMLElement)]);
      expect(part(container, `${GRID}_${card}`)).toHaveClass("min-w-0", "grid-cols-[minmax(0,1fr)]");
    }
    // Each card keeps its own placement: only the two-column grid positions cards.
    const client = part(container, `${GRID}_client-card`);
    const service = part(container, `${GRID}_service-card`);
    expect(client.className.includes("col-start-1")).toBe(columns === 2);
    expect(service.className.includes("col-start-2")).toBe(columns === 2);
  });

  it.each([
    ["denied", "alert", "이 고객 정보를 볼 수 있는 권한이 없습니다"],
    ["missing", "status", "현재 지점에서 일치하는 고객을 찾을 수 없습니다"],
  ] as const)("explains a %s answer in the kept frame without values, retry or actions", (state, role, message) => {
    const { container } = render(<Harness unresolved={unresolved(state)} />);
    expect(within(part(container, PREFIX)).getByRole(role)).toHaveTextContent(message);
    for (const tab of screen.getAllByRole("tab")) expect(tab).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("button", { name: /다시 시도|예약 확정/ })).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
    expect(part(container, `${GRID}`)).not.toBeInTheDocument();
    expect(eformsignApi.getDocumentsByClientId).not.toHaveBeenCalled();
  });

  describe("keyboard access to overflowing label and value boxes", () => {
    // jsdom has no layout: report every one-line scrolling box as wider than it is shown.
    const overflow = (scrollWidth: number, clientWidth: number) => {
      const scroll = jest.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(scrollWidth);
      const client = jest.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(clientWidth);
      return () => { scroll.mockRestore(); client.mockRestore(); };
    };
    const stops = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-source-component="InfoRow"] [tabindex="0"][role="group"]'));
    const labelOf = (key: string) => t("ko", `clients.form.${key}`);

    it("makes a label and a value that overflow named keyboard stops with an inset focus ring", () => {
      const restore = overflow(200, 100);
      try {
        const { container } = render(<Harness client={base} />);
        const row = screen.getByText(labelOf("address")).closest('[data-source-component="InfoRow"]') as HTMLElement;
        const named = within(row).getAllByRole("group", { name: labelOf("address") });
        // The label box and the value box are both stops, each named by the row's label.
        expect(named).toHaveLength(2);
        for (const box of named) {
          expect(box).toHaveAttribute("tabindex", "0");
          expect(box).toHaveClass("overflow-x-auto", "focus-visible:outline-offset-[-2px]");
        }
        expect(named[0]).toHaveTextContent(labelOf("address"));
        expect(named[1]).toHaveTextContent(base.address as string);
        expect(stops(container)).toHaveLength(17 * 2);
      } finally {
        restore();
      }
    });

    it("keeps boxes that fit out of the tab order", () => {
      const restore = overflow(100, 100);
      try {
        const { container } = render(<Harness client={base} />);
        expect(stops(container)).toHaveLength(0);
        expect(container.querySelector('[data-source-component="InfoRow"] [tabindex]')).toBeNull();
      } finally {
        restore();
      }
    });

    it("keeps pending rows out of the tab order even when their text overflows, then adds stops on resolve", () => {
      const restore = overflow(200, 100);
      try {
        const { container, rerender } = render(<Harness unresolved={unresolved("pending")} />);
        expect(stops(container)).toHaveLength(0);
        // An overflowing pending label is explicitly out of the Tab order too: with no tabindex a
        // text-only scroller is a native Tab stop in Chrome 132+.
        const labels = Array.from(container.querySelectorAll<HTMLElement>('[data-source-component="InfoRow"] > .overflow-x-auto'));
        expect(labels.length).toBeGreaterThan(0);
        for (const label of labels) expect(label).toHaveAttribute("tabindex", "-1");
        expect(container.querySelectorAll('[data-source-component="InfoRow"] [tabindex]:not([tabindex="-1"])')).toHaveLength(0);
        rerender(<Harness client={base} />);
        expect(stops(container)).toHaveLength(17 * 2);
      } finally {
        restore();
      }
    });
  });

  it("reports a failure with a retry that asks once, then recovers into the same frame", () => {
    const { container, rerender } = render(<Harness unresolved={unresolved("error")} />);
    const frame = part(container, PREFIX);
    const alert = within(frame).getByRole("alert");
    expect(alert).toHaveTextContent("고객 정보를 불러오지 못했습니다");
    for (const tab of screen.getAllByRole("tab")) expect(tab).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<Harness unresolved={unresolved("error", true)} />);
    expect(within(screen.getByRole("alert")).getByRole("button", { name: "다시 시도 중" })).toBeDisabled();

    rerender(<Harness unresolved={unresolved("pending")} />);
    expect(part(container, PREFIX)).toBe(frame);
    rerender(<Harness client={base} />);
    expect(part(container, PREFIX)).toBe(frame);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(frame).toHaveTextContent("연결 고객");
  });
});
