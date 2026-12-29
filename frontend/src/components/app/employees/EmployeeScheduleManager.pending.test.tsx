import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen, within } from "@testing-library/react";

import { useAllClients } from "@/hooks/useClients";
import type { Client } from "@/lib/client/types";
import { EmployeeScheduleManager, formatScheduleCount } from "./EmployeeScheduleManager";

jest.mock("@/hooks/useClients", () => ({ useAllClients: jest.fn() }));
jest.mock("@/components/app/clients/ClientDetailPanel", () => ({ ClientDetailPanel: () => null }));

const mockedUseClients = jest.mocked(useAllClients);

function replacementClient(id: number, name: string): Client {
  return {
    id, name, birthday: null, dueDate: null, birthDate: null, address: null, phone: null,
    primaryEmployee: null, secondaryEmployee: null, type: null, duration: null,
    fullPrice: null, grant: null, actualPrice: null, startDate: null, endDate: null,
    careCenter: null, voucherClient: true, breastPump: false, serviceStatus: "replacement_requested",
    bookingConfirmedAt: null, eDocId: null, hasSigned: false, documentStatus: null,
  };
}

function setQuery(result: Record<string, unknown>) {
  mockedUseClients.mockReturnValue({ refetch: jest.fn(), isError: false, ...result } as unknown as ReturnType<typeof useAllClients>);
}

const NAME = "test_schedule_manager";
const element = () => <EmployeeScheduleManager data-component={NAME} />;

/** Everything that must not move between the waiting and the resolved render. */
function frameNodes(container: HTMLElement) {
  return {
    workspace: container.querySelector('[data-slot="schedule-workspace"]'),
    grid: container.querySelector('[data-slot="calendar-grid"]'),
    weekdays: container.querySelector('[data-slot="calendar-weekdays"]'),
    days: container.querySelector('[data-slot="calendar-days"]'),
    enterWrapper: container.querySelector('[data-slot="schedule-content-enter"]'),
    monthControls: container.querySelector('[data-slot="month-controls"]'),
    agenda: container.querySelector(`[data-component="${NAME}_agenda-panel"]`),
    agendaCount: container.querySelector('[data-slot="agenda-count"]'),
    dayButtons: Array.from(container.querySelectorAll('[data-slot="calendar-day"]')),
  };
}

afterEach(() => jest.clearAllMocks());

describe.each([
  ["a month with two events", [replacementClient(1, "박서연"), replacementClient(2, "이하늘")], 2],
  ["a month without events", [], 0],
] as const)("EmployeeScheduleManager pending -> resolved with %s", (_label, rows, count) => {
  it("keeps one persistent calendar frame and waits only on the schedule values", () => {
    setQuery({ data: undefined, isLoading: true, isFetching: true });
    const { container, rerender } = render(element());
    const pending = frameNodes(container);

    // The structure that is already known is real, enabled content from the first render.
    expect(screen.getByRole("status", { name: "일정 로딩 중" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "달력" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "이전 달" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다음 달" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "오늘" })).toBeEnabled();
    expect(Array.from(pending.weekdays!.children, (node) => node.textContent)).toEqual(["일", "월", "화", "수", "목", "금", "토"]);
    expect(pending.dayButtons.length).toBeGreaterThanOrEqual(28);
    expect(pending.dayButtons.some((day) => day.hasAttribute("aria-current"))).toBe(true);
    expect(pending.grid).toHaveAttribute("aria-busy", "true");

    // No false event marks, no false zero: only the count and list slots wait.
    expect(container.querySelectorAll('[data-slot="calendar-events"]:not(:empty)')).toHaveLength(0);
    expect(pending.agendaCount!.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
    expect(pending.agendaCount).not.toHaveTextContent("건");
    expect(pending.agenda!.querySelectorAll('[data-state="loading"]')).toHaveLength(3);
    expect(screen.queryByText("선택한 날짜의 일정이 없습니다.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    setQuery({ data: rows, isLoading: false, isFetching: false });
    rerender(element());
    const resolved = frameNodes(container);

    // Same DOM nodes, same cells, same month wrapper: nothing was remounted or re-animated.
    expect(resolved.workspace).toBe(pending.workspace);
    expect(resolved.grid).toBe(pending.grid);
    expect(resolved.weekdays).toBe(pending.weekdays);
    expect(resolved.days).toBe(pending.days);
    expect(resolved.enterWrapper).toBe(pending.enterWrapper);
    expect(resolved.monthControls).toBe(pending.monthControls);
    expect(resolved.agenda).toBe(pending.agenda);
    expect(resolved.agendaCount).toBe(pending.agendaCount);
    expect(resolved.dayButtons).toHaveLength(pending.dayButtons.length);
    resolved.dayButtons.forEach((day, index) => expect(day).toBe(pending.dayButtons[index]));
    expect(resolved.grid).not.toHaveAttribute("aria-busy");
    expect(screen.queryByRole("status", { name: "일정 로딩 중" })).not.toBeInTheDocument();
    expect(container.querySelector('[data-state="loading"]')).not.toBeInTheDocument();

    // Real values replace the waiting slots.
    expect(resolved.agendaCount).toHaveTextContent(`${count}건`);
    if (count > 0) {
      expect(container.querySelectorAll(`[data-component="${NAME}_agenda_row"]`)).toHaveLength(count);
      expect(within(resolved.days as HTMLElement).getAllByText(/교체 요청 · /)).toHaveLength(count);
    } else {
      expect(screen.getByText("선택한 날짜의 일정이 없습니다.")).toBeInTheDocument();
      expect(container.querySelectorAll('[data-slot="calendar-events"]:not(:empty)')).toHaveLength(0);
    }
  });
});

it("reserves the list view subtitle and rows while pending and shows the real count afterwards", () => {
  setQuery({ data: undefined, isLoading: true, isFetching: true });
  const { container, rerender } = render(element());
  fireEventTab("목록");
  const panel = container.querySelector(`[data-component="${NAME}_list-panel"]`)!;
  const subtitle = panel.querySelector('[data-slot="schedule-list-summary"]')!;
  // The known date range stays; only the count is a local inline skeleton.
  expect(subtitle).toHaveTextContent(/2026.*~.*·/);
  expect(subtitle).not.toHaveTextContent("건");
  const countSlot = subtitle.querySelector('[data-slot="schedule-list-count"]')!;
  expect(countSlot).toHaveAttribute("aria-busy", "true");
  expect(subtitle).toHaveAttribute("data-component", `${NAME}_list-panel_top-area_sub-header_summary`);
  expect(countSlot).toHaveAttribute("data-component", `${NAME}_list-panel_top-area_sub-header_summary_count`);
  expect(countSlot.querySelector('[data-slot="skeleton"]')).toHaveAttribute("data-component", `${NAME}_list-panel_top-area_sub-header_summary_count_placeholder`);
  expect(countSlot.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
  // The placeholder sits in the same count box as the loaded value; that box is sized by a hidden widest-label sizer.
  const pendingBox = countSlot.querySelector('[data-slot="schedule-list-count-box"]')!;
  expect(pendingBox).toHaveClass("relative", "inline-grid", "whitespace-nowrap", "tabular-nums", "before:invisible", "before:content-['조회_실패']",
    "after:invisible", "after:col-start-1", "after:row-start-1", "after:content-['9999999건']");
  expect(countSlot.querySelector('[data-slot="skeleton"]')).toHaveClass("col-start-1", "row-start-1", "w-full");
  expect(panel.querySelectorAll('[data-state="loading"]')).toHaveLength(3);
  expect(screen.queryByText("조회 기간의 일정이 없습니다.")).not.toBeInTheDocument();

  setQuery({ data: [replacementClient(1, "박서연")], isLoading: false, isFetching: false });
  rerender(element());
  expect(panel.querySelector('[data-slot="schedule-list-summary"]')).toBe(subtitle);
  expect(panel.querySelector('[data-slot="panel-subtitle"]')).not.toBeInTheDocument();
  expect(subtitle.querySelector('[data-slot="schedule-list-count"]')).not.toHaveAttribute("aria-busy");
  expect(subtitle).toHaveTextContent(/2026.*~.*· 1건/);
  expect(panel.querySelector('[data-state="loading"]')).not.toBeInTheDocument();
  // The loaded value uses the identical count box (same classes, hence the same intrinsic width) and never clips.
  const loadedBox = subtitle.querySelector('[data-slot="schedule-list-count-box"]')!;
  expect(loadedBox.className).toBe(pendingBox.className);
  const value = subtitle.querySelector('[data-slot="schedule-list-count-value"]')!;
  // The visible value is out of the grid flow, so it never takes part in the box sizing.
  expect(value).toHaveClass("absolute", "inset-0");
  expect(value).not.toHaveClass("col-start-1", "row-start-1");
  for (const cls of ["w-[4em]", "min-w-[2.5em]", "overflow-hidden", "truncate", "inline-block"]) {
    expect(value).not.toHaveClass(cls);
    expect(loadedBox).not.toHaveClass(cls);
  }
  expect(countSlot.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
  expect(loadedBox).not.toHaveAttribute("title");
});

it("renders counts above six digits compactly with the exact count as title and accessible label", () => {
  expect(formatScheduleCount(0)).toEqual({ text: "0건", full: null });
  expect(formatScheduleCount(10000)).toEqual({ text: "10000건", full: null });
  expect(formatScheduleCount(999999)).toEqual({ text: "999999건", full: null });
  const compact = formatScheduleCount(1234567);
  expect(compact.text).toBe("123만건");
  expect(compact.full).toBe("1,234,567건");
  expect(formatScheduleCount(1234567890).text.length).toBeLessThan("999999건".length);
});

it("derives the empty list slot and its message from the rows wrapper path", () => {
  setQuery({ data: [], isLoading: false, isFetching: false });
  const { container } = render(element());
  fireEventTab("목록");
  const wrapper = container.querySelector(`[data-component="${NAME}_list_list_rows"]`);
  if (!wrapper) throw new Error("list rows wrapper is missing");
  const slot = wrapper.querySelector('[data-slot="schedule-entry-empty"]');
  expect(slot).toHaveAttribute("data-component", `${NAME}_list_list_rows_empty`);
  expect(wrapper.querySelector(`[data-component="${NAME}_list_list_rows_empty_copy"]`)).toHaveTextContent("조회 기간의 일정이 없습니다.");
  expect(container.querySelector(`[data-component$="_list_empty"]`)).not.toBeInTheDocument();
});

it("keeps the whole workspace on a failed first load and shows the failure and retry only in the value slots", () => {
  const refetch = jest.fn();
  setQuery({ data: undefined, isLoading: true, isFetching: true });
  const { container, rerender } = render(element());
  const pending = frameNodes(container);

  setQuery({ data: undefined, isLoading: false, isError: true, isFetching: false, refetch });
  rerender(element());
  const failed = frameNodes(container);

  // Nothing structural is replaced or remounted by the failure.
  expect(failed.workspace).toBeInTheDocument();
  expect(failed.workspace).toBe(pending.workspace);
  expect(failed.grid).toBe(pending.grid);
  expect(failed.weekdays).toBe(pending.weekdays);
  expect(failed.days).toBe(pending.days);
  expect(failed.enterWrapper).toBe(pending.enterWrapper);
  expect(failed.monthControls).toBe(pending.monthControls);
  expect(failed.agenda).toBe(pending.agenda);
  expect(failed.agendaCount).toBe(pending.agendaCount);
  failed.dayButtons.forEach((day, index) => expect(day).toBe(pending.dayButtons[index]));
  expect(screen.getByRole("button", { name: "이전 달" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "오늘" })).toBeEnabled();
  expect(failed.grid).not.toHaveAttribute("aria-busy");

  // No stale or false marks: no events, no false zero, no loading state left behind.
  expect(container.querySelectorAll('[data-slot="calendar-events"]:not(:empty)')).toHaveLength(0);
  expect(failed.agendaCount).toHaveTextContent("조회 실패");
  expect(failed.agendaCount).not.toHaveTextContent("0건");
  expect(screen.queryByText("선택한 날짜의 일정이 없습니다.")).not.toBeInTheDocument();
  expect(screen.queryByRole("status", { name: "일정 로딩 중" })).not.toBeInTheDocument();
  expect(container.querySelector('[data-state="loading"]')).not.toBeInTheDocument();

  // Exactly one retryable alert, inside the agenda panel.
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(failed.agenda!.querySelector('[role="alert"]')).toHaveTextContent("일정을 불러오지 못했습니다");
  screen.getByRole("button", { name: "다시 시도" }).click();
  expect(refetch).toHaveBeenCalledTimes(1);

  // The retry in flight and its success keep the same frame too.
  setQuery({ data: undefined, isLoading: true, isFetching: true, refetch });
  rerender(element());
  expect(frameNodes(container).workspace).toBe(pending.workspace);
  setQuery({ data: [replacementClient(1, "박서연")], isLoading: false, isFetching: false, refetch });
  rerender(element());
  const resolved = frameNodes(container);
  expect(resolved.workspace).toBe(pending.workspace);
  expect(resolved.grid).toBe(pending.grid);
  expect(resolved.agendaCount).toHaveTextContent("1건");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps the list view date range on a failed first load and never shows a false empty list", () => {
  setQuery({ data: undefined, isLoading: false, isError: true });
  const { container } = render(element());
  fireEventTab("목록");
  const panel = container.querySelector(`[data-component="${NAME}_list-panel"]`)!;
  const subtitle = panel.querySelector('[data-slot="schedule-list-summary"]')!;
  expect(subtitle).toHaveTextContent(/2026.*~.*· 조회 실패/);
  expect(subtitle).not.toHaveAttribute("aria-busy");
  expect(screen.queryByText("조회 기간의 일정이 없습니다.")).not.toBeInTheDocument();
  expect(panel.querySelector('[data-slot="schedule-list-failed"]')).toHaveTextContent("선택한 날짜의 서비스 일정 패널에서 다시 시도");
  expect(panel.querySelector('[data-slot="schedule-list-failed"]')).not.toHaveTextContent("오른쪽");
});

describe("schedule frame geometry", () => {
  it("reserves the same two-event plus overflow lines in every day cell, pending or loaded", () => {
    const clients = [1, 2, 3, 4].map((id) => replacementClient(id, `고객${id}`));
    setQuery({ data: undefined, isLoading: true, isFetching: true });
    const { container, rerender } = render(element());
    const slotClasses = () => Array.from(container.querySelectorAll('[data-slot="calendar-events"]'), (node) => node.className);
    const pendingClasses = slotClasses();

    setQuery({ data: clients, isLoading: false, isFetching: false });
    rerender(element());
    const slots = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="calendar-events"]'));
    // Today holds four events: two lines plus "+2건 더보기", all inside one reserved slot.
    const busy = slots.find((slot) => slot.textContent?.includes("더보기"))!;
    expect(busy.querySelectorAll("span.truncate")).toHaveLength(3);
    expect(busy).toHaveTextContent("+2건 더보기");

    // Every cell has the identical reservation (3 x 16px lines + 2 x 4px gaps), clipped by nothing.
    expect(slotClasses()).toEqual(pendingClasses);
    slots.forEach((slot) => {
      expect(slot).toHaveClass("min-h-14", "shrink-0");
      expect(slot).not.toHaveClass("overflow-hidden");
    });
    expect(container.querySelector('[data-slot="calendar-days"]')).toHaveClass("auto-rows-fr");
  });

  it("keeps both measured list viewports mounted and filling the panel, with their own scroll, and never slides the agenda in while loading", () => {
    const main = (container: HTMLElement) => container.querySelector(`[data-component="${NAME}_agenda-panel_main"]`)!;
    const viewports = (container: HTMLElement) => ["agenda", "list"].map((key) => container.querySelector(`[data-component="${NAME}_${key}_list"]`));
    setQuery({ data: undefined, isLoading: true, isFetching: true });
    const { container, rerender } = render(element());
    const pendingMain = main(container);
    const pendingViewports = viewports(container);
    expect(pendingViewports[0]).toBeInTheDocument();
    expect(pendingMain).not.toHaveClass("animate-v3-slide-up");
    expect(pendingViewports[0]!.querySelectorAll('[data-state="loading"]')).toHaveLength(3);
    const agendaWrapper = () => container.querySelector(`[data-component="${NAME}_agenda_list_rows"]`);
    const pendingAgendaWrapper = agendaWrapper();
    // The rows wrapper keeps the same box classes whether it holds loading rows, one row or the empty message.
    const pendingWrapperBox = ["relative", "-mx-2", "flex", "flex-col", "gap-2", "px-2", "min-h-0", "flex-1"];
    expect(agendaWrapper()).toHaveClass(...pendingWrapperBox);

    for (const rows of [[replacementClient(1, "박서연")], []]) {
      setQuery({ data: rows, isLoading: false, isFetching: false });
      rerender(element());
      expect(main(container)).toBe(pendingMain);
      expect(main(container)).not.toHaveClass("animate-v3-slide-up");
      // The measured `_list` nodes are the same elements with the same fill classes: rows, one row or the
      // empty message render inside them, so the box never depends on the row count.
      expect(viewports(container)[0]).toBe(pendingViewports[0]);
      expect(viewports(container)[0]).toHaveClass("min-h-0", "flex-1", "overflow-y-auto");
      expect(viewports(container)[0]!.parentElement).toHaveClass("min-h-0", "flex-1");
      // The very same wrapper node survives pending, one row and the empty success (not a look-alike replacement).
      expect(agendaWrapper()).toBe(pendingAgendaWrapper);
      expect(pendingAgendaWrapper).toBeInTheDocument();
      expect(agendaWrapper()!.parentElement).toBe(viewports(container)[0]);
      expect(agendaWrapper()).toHaveClass(...pendingWrapperBox);
    }
    // Empty success: the viewport stays and holds the empty message instead of disappearing.
    expect(within(viewports(container)[0] as HTMLElement).getByText("선택한 날짜의 일정이 없습니다.")).toBeInTheDocument();
    expect(agendaWrapper()).toBe(pendingAgendaWrapper);
    expect(agendaWrapper()!.querySelector('[data-slot="schedule-entry-empty"]')).toHaveClass("flex-1");

    // The list view keeps its measured viewport through pending, one row and empty success too.
    fireEventTab("목록");
    expect(viewports(container)[1]).toBeInTheDocument();
    expect(viewports(container)[1]).toHaveClass("min-h-0", "flex-1", "overflow-y-auto");
    expect(within(viewports(container)[1] as HTMLElement).getByText("조회 기간의 일정이 없습니다.")).toBeInTheDocument();
    setQuery({ data: undefined, isLoading: true, isFetching: true });
    rerender(element());
    expect(viewports(container)[1]!.querySelectorAll('[data-state="loading"]')).toHaveLength(3);
    setQuery({ data: [replacementClient(1, "박서연")], isLoading: false, isFetching: false });
    rerender(element());
    expect(viewports(container)[1]).toHaveClass("min-h-0", "flex-1", "overflow-y-auto");
    expect(viewports(container)[1]!.querySelectorAll(`[data-component="${NAME}_list_row"]`)).toHaveLength(1);

    // The nested rows wrapper tracks the viewport's available height in every state and its rows never shrink,
    // so a long list only extends the viewport's own scroll overflow instead of growing the wrapper box.
    for (const key of ["agenda", "list"]) {
      const wrapper = container.querySelector(`[data-component="${NAME}_${key}_list_rows"]`);
      expect(wrapper).toBeInTheDocument();
      expect(wrapper).toHaveClass("min-h-0", "flex-1");
      expect(wrapper).not.toHaveClass("overflow-y-auto", "overflow-hidden");
      if (!wrapper) throw new Error(`${NAME}_${key}_list_rows wrapper is missing`);
      wrapper.querySelectorAll('[data-slot="animated-slot-list-item"]').forEach((row) => expect(row).toHaveClass("shrink-0"));
    }

    // Choosing another date is navigation, so only then does the agenda slide in.
    const target = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="calendar-day"]:not([aria-current])'))
      .find((day) => !day.hasAttribute("disabled") && day.getAttribute("aria-pressed") === "false")!;
    act(() => target.click());
    expect(main(container)).toHaveClass("animate-v3-slide-up");
  });

  it("never animates or translates the first frame and fades without translating after month navigation", () => {
    setQuery({ data: undefined, isLoading: true, isFetching: true });
    const { container } = render(element());
    const wrapper = () => container.querySelector('[data-slot="schedule-content-enter"]')!;
    expect(wrapper()).not.toHaveClass("schedule-content-enter");
    act(() => screen.getByRole("button", { name: "다음 달" }).click());
    expect(wrapper()).toHaveClass("schedule-content-enter");

    const css = readFileSync(join(__dirname, "../../../app/globals.css"), "utf8");
    const keyframes = css.match(/@keyframes schedule-content-enter\s*\{[^\n]*/)![0];
    expect(keyframes).not.toMatch(/translate|transform/);
  });
});

function fireEventTab(name: string) {
  act(() => screen.getByRole("tab", { name }).click());
}
