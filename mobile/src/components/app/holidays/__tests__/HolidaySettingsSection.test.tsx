import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { dashboardQueryKeys } from "@/hooks/useDashboardDue";
import { holidaySettingsApi } from "@/services/holiday-settings";
import { holidayReviewApi, type HolidayReviewEvent } from "@/services/holiday-review";
import type { BranchHolidayYear } from "@/services/holidays";
import { PROBLEM_CATALOG } from "@babyjamjam/shared";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HolidaySettingsSection } from "../HolidaySettingsSection";
import styles from "../holiday-page-shell.module.css";

const mockToast = jest.fn();
jest.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));

jest.mock("@/lib/date/business-days", () => ({
  ...jest.requireActual("@/lib/date/business-days"),
  isoDateInKorea: () => "2026-10-01",
}));

jest.mock("@/services/holiday-settings", () => ({
  holidaySettingsApi: {
    getYear: jest.fn(),
    createOverride: jest.fn(),
    deleteOverride: jest.fn(),
    syncNow: jest.fn(),
  },
}));

jest.mock("@/services/holiday-review", () => ({
  ...jest.requireActual("@/services/holiday-review"),
  holidayReviewApi: {
    listEvents: jest.fn().mockResolvedValue([]),
    listItems: jest.fn().mockResolvedValue([]),
    resolve: jest.fn(),
  },
}));

const api = holidaySettingsApi as jest.Mocked<typeof holidaySettingsApi>;
const reviewApi = holidayReviewApi as jest.Mocked<typeof holidayReviewApi>;

const YEAR_2026: BranchHolidayYear = {
  year: 2026,
  revision: 1,
  supported: true,
  synced: true,
  // 2026-10-01 04:00 KST
  lastSyncedAt: "2026-09-30T19:00:00.000Z",
  holidays: [
    { date: "2026-09-25", name: "추석", source: "public", excluded: false, overrideId: null },
    { date: "2026-10-03", name: "개천절", source: "public", excluded: false, overrideId: null },
    { date: "2026-10-05", name: "대체공휴일(개천절)", source: "public", excluded: false, overrideId: null },
    { date: "2026-10-09", name: "한글날", source: "public", excluded: true, overrideId: "ovr-exclude" },
    { date: "2026-10-20", name: "임시공휴일", source: "branch_add", excluded: false, overrideId: "ovr-add" },
    { date: "2026-12-25", name: "성탄절", source: "builtin", excluded: false, overrideId: null },
  ],
  inactiveOverrides: [
    { id: "inactive-future", date: "2026-11-02", kind: "add", name: "옛 임시공휴일" },
    { id: "inactive-past", date: "2026-09-01", kind: "exclude", name: null },
  ],
};

const YEAR_2027: BranchHolidayYear = {
  year: 2027,
  revision: 2,
  supported: true,
  synced: false,
  lastSyncedAt: null,
  holidays: [{ date: "2027-01-01", name: "신정", source: "builtin", excluded: false, overrideId: null }],
  inactiveOverrides: [],
};

function renderSection() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = jest.spyOn(queryClient, "invalidateQueries");
  render(
    <QueryClientProvider client={queryClient}>
      <HolidaySettingsSection branchId="branch-1" branchName="인천 남동지점" />
    </QueryClientProvider>,
  );
  return { invalidate, queryClient };
}

function rowFor(name: string): HTMLElement {
  const row = screen.getByText(name).closest("li");
  if (!row) throw new Error(`row not found: ${name}`);
  return row;
}

describe("HolidaySettingsSection", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    reviewApi.listEvents.mockResolvedValue([]);
    api.getYear.mockImplementation(async (_branchId, year) => (year === 2027 ? YEAR_2027 : YEAR_2026));
    api.createOverride.mockResolvedValue(undefined);
    api.deleteOverride.mockResolvedValue(undefined);
  });

  it("keeps a 34px sync/year gap while the add form and list retain 16px gaps", async () => {
    const style = document.createElement("style");
    style.textContent = readFileSync(join(__dirname, "../holiday-page-shell.module.css"), "utf8");
    document.head.append(style);
    try {
      renderSection();
      await screen.findByText("한글날");
      const sync = screen.getByRole("button", { name: "지금 동기화" });
      const tabs = screen.getByRole("tablist", { name: "연도" });
      const controls = tabs.closest('[data-slot="holiday-sync-controls"]');
      expect(controls).toHaveAttribute("data-component", "mobile_holidays_settings_content_card_body_sync-controls");
      expect(controls).toContainElement(sync);
      expect(controls).toHaveClass(styles.syncControls);
      expect(controls).toHaveStyle({ display: "flex", flexDirection: "column", gap: "34px", flexShrink: "0" });
      expect(controls?.parentElement).toHaveStyle({ gap: "16px", minHeight: "0", overflowY: "auto" });
      expect(controls).not.toContainElement(screen.getByRole("button", { name: "공휴일 추가" }));
      expect(document.querySelector('[data-slot="holiday-list-scroll"]')).toHaveStyle({ minHeight: "128px", overflowY: "auto" });
    } finally {
      style.remove();
    }
  });

  it("keeps controls outside the internal holiday-list scroller", async () => {
    renderSection();
    await screen.findByText("한글날");
    const scroller = document.querySelector('[data-slot="holiday-list-scroll"]');
    expect(scroller).toContainElement(screen.getByText("한글날"));
    expect(scroller).toContainElement(screen.getByText("옛 임시공휴일"));
    expect(scroller?.firstElementChild).toContainElement(screen.getByText("한글날"));
    expect(scroller).not.toContainElement(screen.getByRole("heading", { name: "지점 공휴일" }));
    expect(scroller).not.toContainElement(screen.getByRole("button", { name: "지금 동기화" }));
    expect(scroller).not.toContainElement(screen.getByRole("tablist", { name: "연도" }));
    expect(scroller).not.toContainElement(screen.getByRole("button", { name: "공휴일 추가" }));
  });

  it("keeps each shell-body child and sync control under its full parent data-component prefix", async () => {
    renderSection();
    await screen.findByText("한글날");

    const body = document.querySelector('[data-slot="holiday-settings-body"]');
    const controls = document.querySelector('[data-slot="holiday-sync-controls"]');
    const strip = screen.getByRole("button", { name: "지금 동기화" }).parentElement;
    const tabs = screen.getByRole("tablist", { name: "연도" });
    const toolbar = tabs.parentElement;
    const addForm = screen.getByRole("button", { name: "공휴일 추가" }).closest("form");
    const scroller = document.querySelector('[data-slot="holiday-list-scroll"]');

    expect(body).toHaveAttribute("data-component", "mobile_holidays_settings_content_card_body");
    const children = [
      [controls, body, "sync-controls"],
      [strip, controls, "sync-strip"],
      [toolbar, controls, "toolbar"],
      [tabs, toolbar, "year-tabs"],
      [tabs.querySelector('span[aria-hidden="true"]'), tabs, "indicator"],
      [screen.getByRole("tab", { name: "2026" }), tabs, "current"],
      [screen.getByRole("tab", { name: "2027" }), tabs, "next"],
      [addForm, body, "add-form"],
      [scroller, body, "list-scroll"],
    ] as const;

    for (const [child, parent, suffix] of children) {
      expect(parent).toHaveAttribute("data-component");
      expect(child).toHaveAttribute("data-component");
      expect(child?.parentElement).toBe(parent);
      const parentPrefix = `${parent?.getAttribute("data-component")}_`;
      expect(child?.getAttribute("data-component")?.startsWith(parentPrefix)).toBe(true);
      expect(child).toHaveAttribute("data-component", `${parentPrefix}${suffix}`);
    }
  });

  it.each([1, 12])("keeps %i review events in the list scroller so they cannot crowd out the controls", async (count) => {
    const events: HolidayReviewEvent[] = Array.from({ length: count }, (_, index) => ({
      id: `review-${index}`,
      date: "2026-10-21",
      change: "added",
      name: `QA-확인 공휴일 ${index}`,
      source: "kasi",
      safeOpen: 1,
      riskOpen: 1,
      createdAt: "2026-10-01T00:00:00.000Z",
    }));
    reviewApi.listEvents.mockResolvedValue(events);
    renderSection();

    expect(await screen.findAllByRole("button", { name: "목록 보기" })).toHaveLength(count);
    const scroller = document.querySelector('[data-slot="holiday-list-scroll"]');
    const reviews = document.querySelector<HTMLElement>('[data-slot="holiday-review-cards"]');
    expect(scroller).toContainElement(reviews);
    expect(scroller?.firstElementChild).toBe(reviews);
    expect(scroller).toContainElement(screen.getByText("한글날"));
    expect(scroller).toContainElement(screen.getByText("옛 임시공휴일"));
    expect(scroller).not.toContainElement(screen.getByRole("button", { name: "지금 동기화" }));
    expect(scroller).not.toContainElement(screen.getByRole("tablist", { name: "연도" }));
    expect(scroller).not.toContainElement(screen.getByLabelText("날짜"));
    expect(scroller).not.toContainElement(screen.getByLabelText("이름"));
    expect(scroller).not.toContainElement(screen.getByRole("button", { name: "공휴일 추가" }));

    fireEvent.change(screen.getByLabelText("날짜"), { target: { value: "20261022" } });
    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "QA-추가 공휴일" } });
    fireEvent.click(screen.getByRole("button", { name: "공휴일 추가" }));
    await waitFor(() => {
      expect(api.createOverride).toHaveBeenCalledWith("branch-1", {
        date: "2026-10-22",
        kind: "add",
        name: "QA-추가 공휴일",
      });
      expect(screen.getByLabelText("날짜")).toHaveValue("");
    });
  });

  it("shows the simplified header, full-width year toggle and last sync time (KST)", async () => {
    renderSection();

    expect(await screen.findByText("대체공휴일(개천절)")).toBeInTheDocument();
    expect(api.getYear).toHaveBeenCalledWith("branch-1", 2026);
    expect(screen.getByRole("heading", { name: "지점 공휴일" })).toBeInTheDocument();
    expect(document.querySelector("[data-slot='holiday-branch-pill']")).toBeNull();
    expect(document.querySelector("[data-slot='holiday-count']")).toBeNull();
    expect(document.querySelector("[data-slot='holiday-scope-note']")).toBeNull();
    expect(screen.queryByText(/공공데이터 공휴일은 모든 지점에 똑같이 적용돼요/)).not.toBeInTheDocument();
    expect(screen.queryByText(/계약 종료일과 서비스 일정의 영업일 계산/)).not.toBeInTheDocument();
    expect(document.querySelector("[data-slot='list-panel-header'] svg")).toBeNull();
    expect(screen.getByRole("tablist", { name: "연도" })).toHaveAttribute("data-source-component", "TogglePill");
    expect(screen.getByRole("tablist", { name: "연도" })).toHaveClass("w-full");
    expect(screen.getByRole("tab", { name: "2026" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "2027" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByText("마지막 동기화 10월 1일 04:00")).toBeInTheDocument();
    expect(document.querySelector("[data-slot='holiday-review-cards']")).toBeNull();
  });

  it("shows the not-synced notice and loads the next year on its tab", async () => {
    renderSection();
    await screen.findByText("한글날");

    fireEvent.click(screen.getByRole("tab", { name: "2027" }));

    expect(await screen.findByText("신정")).toBeInTheDocument();
    expect(api.getYear).toHaveBeenCalledWith("branch-1", 2027);
    expect(screen.getByText("아직 동기화되지 않았어요 (기본 공휴일 목록 사용 중)")).toBeInTheDocument();
  });

  it("switches the year from the keyboard and exposes the selected tab accessibly", async () => {
    renderSection();
    await screen.findByText("한글날");

    const tab2026 = screen.getByRole("tab", { name: "2026" });
    expect(screen.getByRole("tablist", { name: "연도" })).toHaveAttribute("data-component", "mobile_holidays_settings_content_card_body_sync-controls_toolbar_year-tabs");
    act(() => tab2026.focus());
    fireEvent.keyDown(tab2026, { key: "ArrowRight" });

    expect(await screen.findByText("신정")).toBeInTheDocument();
    expect(api.getYear).toHaveBeenCalledWith("branch-1", 2027);
    expect(screen.getByRole("tab", { name: "2027" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "2026" })).toHaveAttribute("aria-selected", "false");
  });

  it("renders the source chip and the right action for each row", async () => {
    renderSection();
    await screen.findByText("한글날");

    const publicRow = rowFor("대체공휴일(개천절)");
    expect(within(publicRow).getByText("10월 5일 (월)")).toBeInTheDocument();
    expect(within(publicRow).getByText("공공데이터")).toBeInTheDocument();
    expect(within(publicRow).getByRole("button", { name: "제외" })).toBeInTheDocument();

    const builtinRow = rowFor("성탄절");
    expect(within(builtinRow).getByText("공공데이터")).toBeInTheDocument();
    expect(within(builtinRow).getByRole("button", { name: "제외" })).toBeInTheDocument();

    const excludedRow = rowFor("한글날");
    expect(within(excludedRow).getByText("지점 제외")).toBeInTheDocument();
    expect(within(excludedRow).getByRole("button", { name: "다시 포함" })).toBeInTheDocument();

    const addedRow = rowFor("임시공휴일");
    expect(within(addedRow).getByText("지점 추가")).toBeInTheDocument();
    expect(within(addedRow).getByRole("button", { name: "삭제" })).toBeInTheDocument();
  });

  it("aligns date, source and past status in equal columns with the name below", async () => {
    renderSection();
    await screen.findByText("한글날");
    for (const name of ["추석", "대체공휴일(개천절)"]) {
      const row = rowFor(name);
      const dateColumn = row.querySelector('[data-slot="holiday-date-column"]');
      const sourceColumn = row.querySelector('[data-slot="holiday-source-column"]');
      const line = dateColumn?.parentElement;
      expect(line?.children).toHaveLength(3);
      for (const column of Array.from(line?.children ?? [])) {
        expect(column).toHaveClass("min-w-0", "flex-[1_1_0]");
      }
      expect(sourceColumn).toHaveClass("justify-start");
      expect(line?.lastElementChild).toHaveClass("justify-end");
      expect(line?.nextElementSibling).toHaveAttribute("data-slot", "holiday-name");
      expect(line?.nextElementSibling).toHaveClass("mt-1");
      expect(row).toHaveClass("py-3");
      expect(row).not.toHaveClass("border", "rounded-2xl");
      expect(row.parentElement).toHaveClass("gap-0");
    }
    const content = document.querySelector('[data-slot="holiday-settings-content"]');
    expect(content).not.toBeNull();
    expect(content?.querySelectorAll('[data-slot="holiday-settings-content"]')).toHaveLength(0);
  });

  it("locks rows before today (no actions) and rows on a weekend get no 제외", async () => {
    renderSection();
    await screen.findByText("한글날");

    const pastRow = rowFor("추석");
    expect(within(pastRow).queryByRole("button")).not.toBeInTheDocument();
    expect(within(pastRow).getByText("지난 날짜")).toBeInTheDocument();

    const weekendRow = rowFor("개천절");
    expect(within(weekendRow).getByText("10월 3일 (토)")).toBeInTheDocument();
    expect(within(weekendRow).queryByRole("button")).not.toBeInTheDocument();
  });

  it("제외 creates an exclude override and refreshes both caches", async () => {
    const { invalidate } = renderSection();
    await screen.findByText("한글날");

    fireEvent.click(within(rowFor("대체공휴일(개천절)")).getByRole("button", { name: "제외" }));

    await waitFor(() => {
      expect(api.createOverride).toHaveBeenCalledWith("branch-1", { date: "2026-10-05", kind: "exclude" });
    });
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["holiday-settings", "branch-1"] });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["holidays", "branch-1"] });
    });
  });

  it("invalidates the dashboard due query after saving a holiday", async () => {
    const { invalidate } = renderSection();
    await screen.findByText("한글날");

    fireEvent.change(screen.getByLabelText("날짜"), { target: { value: "20261022" } });
    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "QA-추가 공휴일" } });
    fireEvent.click(screen.getByRole("button", { name: "공휴일 추가" }));

    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: dashboardQueryKeys.dueAll() });
    });
  });

  it("다시 포함 and 삭제 delete the row's override id", async () => {
    renderSection();
    await screen.findByText("한글날");

    fireEvent.click(within(rowFor("한글날")).getByRole("button", { name: "다시 포함" }));
    await waitFor(() => expect(api.deleteOverride).toHaveBeenCalledWith("branch-1", "ovr-exclude"));

    fireEvent.click(within(rowFor("임시공휴일")).getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(api.deleteOverride).toHaveBeenCalledWith("branch-1", "ovr-add"));
  });

  it("lists only future inactive overrides, with a 삭제 that deletes them", async () => {
    renderSection();
    await screen.findByText("한글날");

    expect(screen.getByText("적용되지 않는 지점 설정")).toBeInTheDocument();
    expect(screen.getByText("공공데이터가 바뀌어 지금은 효과가 없는 설정이에요.")).toBeInTheDocument();
    expect(screen.getByText(/옛 임시공휴일/)).toBeInTheDocument();
    expect(screen.queryByText("9월 1일 (화)")).not.toBeInTheDocument();

    const item = screen.getByText(/옛 임시공휴일/).closest("li") as HTMLElement;
    fireEvent.click(within(item).getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(api.deleteOverride).toHaveBeenCalledWith("branch-1", "inactive-future"));
  });

  describe("add form", () => {
    async function openForm() {
      renderSection();
      await screen.findByText("한글날");
      return {
        date: screen.getByLabelText("날짜"),
        name: screen.getByLabelText("이름"),
        submit: screen.getByRole("button", { name: "공휴일 추가" }),
      };
    }

    it("hyphenates the date while typing digits and creates an add override", async () => {
      const form = await openForm();

      fireEvent.change(form.date, { target: { value: "20261021" } });
      expect(form.date).toHaveValue("2026-10-21");
      fireEvent.change(form.name, { target: { value: "임시공휴일" } });
      fireEvent.click(form.submit);

      await waitFor(() => {
        expect(api.createOverride).toHaveBeenCalledWith("branch-1", {
          date: "2026-10-21",
          kind: "add",
          name: "임시공휴일",
        });
      });
      await waitFor(() => expect(form.date).toHaveValue(""));
    });

    it("rejects a malformed date, a past date, a weekend and a missing name before any request", async () => {
      const form = await openForm();
      fireEvent.change(form.name, { target: { value: "임시공휴일" } });

      fireEvent.change(form.date, { target: { value: "2026" } });
      fireEvent.click(form.submit);
      expect(await screen.findByText("YYYY-MM-DD 형식으로 입력해 주세요.")).toBeInTheDocument();

      fireEvent.change(form.date, { target: { value: "20260930" } });
      fireEvent.click(form.submit);
      expect(await screen.findByText(PROBLEM_CATALOG.HOLIDAY_DATE_IN_PAST.title["ko-KR"])).toBeInTheDocument();

      fireEvent.change(form.date, { target: { value: "20261024" } }); // Saturday
      fireEvent.click(form.submit);
      expect(await screen.findByText(PROBLEM_CATALOG.HOLIDAY_NOT_WEEKDAY.title["ko-KR"])).toBeInTheDocument();

      fireEvent.change(form.date, { target: { value: "20261021" } });
      fireEvent.change(form.name, { target: { value: "  " } });
      fireEvent.click(form.submit);
      expect(await screen.findByText(PROBLEM_CATALOG.HOLIDAY_NAME_REQUIRED.title["ko-KR"])).toBeInTheDocument();

      expect(api.createOverride).not.toHaveBeenCalled();
    });

    it("keeps the input and reports the server's message when the request fails", async () => {
      api.createOverride.mockRejectedValue({
        response: { status: 409, data: { code: "HOLIDAY_ALREADY_PUBLIC", statusCode: 409 } },
      });
      const form = await openForm();

      fireEvent.change(form.date, { target: { value: "20261005" } });
      fireEvent.change(form.name, { target: { value: "중복" } });
      fireEvent.click(form.submit);

      await waitFor(() => {
        expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }));
      });
      expect(form.date).toHaveValue("2026-10-05");
      expect(form.name).toHaveValue("중복");
    });
  });

  describe("지금 동기화", () => {
    it("renders each year's result", async () => {
      api.syncNow.mockResolvedValue({
        results: [
          { year: 2026, status: "unchanged", added: 0, removed: 0 },
          { year: 2027, status: "updated", added: 1, removed: 0 },
          { year: 2028, status: "updated", added: 2, removed: 1 },
          { year: 2029, status: "updated", added: 0, removed: 0 },
          { year: 2030, status: "failed", added: 0, removed: 0, error: "x" },
        ],
      });
      renderSection();
      await screen.findByText("한글날");

      fireEvent.click(screen.getByRole("button", { name: "지금 동기화" }));

      expect(await screen.findByText("2026년 변경 없음")).toBeInTheDocument();
      expect(screen.getByText("2027년 1건 추가")).toBeInTheDocument();
      expect(screen.getByText("2028년 2건 추가 · 1건 삭제")).toBeInTheDocument();
      expect(screen.getByText("2029년 이름 변경 반영")).toBeInTheDocument();
      expect(screen.getByText("2030년 공휴일 정보를 가져오지 못했어요")).toBeInTheDocument();
      expect(api.syncNow).toHaveBeenCalledWith("branch-1");
    });

    it("tells the user to wait on a 429", async () => {
      api.syncNow.mockRejectedValue({ response: { status: 429, data: {} } });
      renderSection();
      await screen.findByText("한글날");

      fireEvent.click(screen.getByRole("button", { name: "지금 동기화" }));

      expect(await screen.findByText("잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
    });
  });

  it("shows an error when the list cannot be loaded", async () => {
    api.getYear.mockRejectedValue(new Error("boom"));
    renderSection();

    expect(await screen.findByText("공휴일 목록을 불러오지 못했어요.")).toBeInTheDocument();
  });

  describe("unknown loads (BJJ-434)", () => {
    const STALE_NOTICE = "최신 정보를 불러오지 못했습니다";
    const NOT_SYNCED = "아직 동기화되지 않았어요 (기본 공휴일 목록 사용 중)";
    const EMPTY_TEXT = "표시할 공휴일이 없어요.";
    const STATUS_SELECTOR = "[data-slot='holiday-sync-status']";

    function statusLine(): string {
      return document.querySelector(STATUS_SELECTOR)?.textContent ?? "";
    }

    it("a failed load with nothing cached shows the failure with a retry, not the empty state or the not-synced notice", async () => {
      api.getYear.mockRejectedValueOnce(new Error("boom"));
      renderSection();

      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText("공휴일 목록을 불러오지 못했어요.")).toBeInTheDocument();
      expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
      expect(screen.queryByText(NOT_SYNCED)).not.toBeInTheDocument();
      expect(statusLine()).toBe("—");
      expect(screen.getByRole("button", { name: "지금 동기화" })).toBeEnabled();

      fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));

      expect(await screen.findByText("대체공휴일(개천절)")).toBeInTheDocument();
      expect(api.getYear).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(statusLine()).toBe("마지막 동기화 10월 1일 04:00");
    });

    it("an offline year switch after a loaded year is paused: skeleton, not the empty state", async () => {
      renderSection();
      await screen.findByText("한글날");
      api.getYear.mockClear();

      onlineManager.setOnline(false);
      try {
        fireEvent.click(screen.getByRole("tab", { name: "2027" }));

        await waitFor(() => {
          expect(document.querySelector("[data-component='mobile_holidays_settings_skeleton']")).not.toBeNull();
        });
        expect(api.getYear).not.toHaveBeenCalled();
        expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
        expect(screen.queryByText("이 연도의 공휴일 정보가 아직 없어요.")).not.toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.queryByText(NOT_SYNCED)).not.toBeInTheDocument();
        expect(statusLine()).toBe("—");
      } finally {
        onlineManager.setOnline(true);
      }
    });

    it("a successful load with no holidays still shows the empty state and no alert", async () => {
      api.getYear.mockResolvedValue({ ...YEAR_2026, holidays: [], inactiveOverrides: [] });
      renderSection();

      expect(await screen.findByText(EMPTY_TEXT)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(statusLine()).toBe("마지막 동기화 10월 1일 04:00");
    });

    it("a successful unsynced year still says it is not synced yet", async () => {
      renderSection();
      await screen.findByText("한글날");
      fireEvent.click(screen.getByRole("tab", { name: "2027" }));

      expect(await screen.findByText("신정")).toBeInTheDocument();
      expect(statusLine()).toBe(NOT_SYNCED);
    });

    it("a failed refetch keeps the cached list under exactly one notice whose retry refetches", async () => {
      const { queryClient } = renderSection();
      await screen.findByText("한글날");

      api.getYear.mockRejectedValueOnce(new Error("boom"));
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ["holiday-settings", "branch-1"] });
      });

      const alert = await screen.findByRole("alert");
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(within(alert).getByText(STALE_NOTICE)).toBeInTheDocument();
      expect(screen.getByText("한글날")).toBeInTheDocument();
      expect(screen.queryByText("공휴일 목록을 불러오지 못했어요.")).not.toBeInTheDocument();
      expect(statusLine()).toBe("마지막 동기화 10월 1일 04:00");

      // A retry still in flight disables the button.
      let release: (value: BranchHolidayYear) => void = () => undefined;
      api.getYear.mockReturnValueOnce(
        new Promise<BranchHolidayYear>((resolve) => {
          release = resolve;
        }),
      );
      fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
      await waitFor(() =>
        expect(within(screen.getByRole("alert")).getByRole("button", { name: "다시 시도 중" })).toBeDisabled(),
      );
      expect(screen.getByText("한글날")).toBeInTheDocument();

      await act(async () => {
        release(YEAR_2026);
      });
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
      expect(screen.getByText("한글날")).toBeInTheDocument();
    });

    it("a failed refetch of a successfully loaded empty year shows the empty text plus the notice, not the failure panel", async () => {
      api.getYear.mockResolvedValueOnce({ ...YEAR_2026, holidays: [], inactiveOverrides: [] });
      const { queryClient } = renderSection();
      await screen.findByText(EMPTY_TEXT);

      api.getYear.mockRejectedValueOnce(new Error("boom"));
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ["holiday-settings", "branch-1"] });
      });

      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText(STALE_NOTICE)).toBeInTheDocument();
      expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument();
      expect(screen.queryByText("공휴일 목록을 불러오지 못했어요.")).not.toBeInTheDocument();
    });
  });
});
