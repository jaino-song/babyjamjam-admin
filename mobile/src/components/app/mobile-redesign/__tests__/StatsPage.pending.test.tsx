import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

import type { StatsViewResponse } from "@/lib/observability/stats-server";

import { StatsPage } from "../StatsPage";

const mockGetStatsView = jest.fn();
let mockSearchParams = new URLSearchParams("period=7");

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useSearchParams: () => mockSearchParams,
  usePathname: () => "/stats",
}));

jest.mock("@/providers/UserProvider", () => ({
  useInitialUser: () => ({ id: 1, role: "owner" }),
}));

jest.mock("@/lib/api/stats", () => ({
  getStatsView: (...args: unknown[]) => mockGetStatsView(...args),
}));

jest.mock("../sliding-card", () => ({
  SlidingCard: ({ list, detail, open }: { list: ReactNode; detail: ReactNode; open: boolean }) => (
    <div data-testid="sliding-card">
      {list}
      {open ? <div data-testid="detail-pane">{detail}</div> : null}
    </div>
  ),
}));

const AVAILABILITY = { posthog: "ready", sentry: "ready" } as const;

type Deferred = { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (error: Error) => void };
// One deferred per fetch call, in call order, so two requests for the same period settle independently.
const requests = new Map<string, Deferred[]>();
const calls = new Map<string, number>();

function slot(view: string, period: number, index: number): Deferred {
  const key = `${view}:${period}`;
  const list = requests.get(key) ?? [];
  requests.set(key, list);
  while (list.length <= index) {
    let resolve!: Deferred["resolve"];
    let reject!: Deferred["reject"];
    const promise = new Promise<unknown>((nextResolve, nextReject) => {
      resolve = nextResolve;
      reject = nextReject;
    });
    list.push({ promise, resolve, reject });
  }
  return list[index]!;
}

/** The nth fetch the page issued (default: the first) for a view and period. */
function requestFor(view: string, period: number, index = 0): Deferred {
  return slot(view, period, index);
}

function nextRequest(view: string, period: number): Promise<unknown> {
  const key = `${view}:${period}`;
  const index = calls.get(key) ?? 0;
  calls.set(key, index + 1);
  return slot(view, period, index).promise;
}

function overview(openErrors: number, inquiryTotal: number): StatsViewResponse<"overview"> {
  return {
    view: "overview",
    availability: AVAILABILITY,
    state: "ready",
    data: {
      errors: { openCount: openErrors } as never,
      inquiries: { selectedRange: { total: inquiryTotal } } as never,
      funnel: null,
      traffic: null,
      topPages: null,
      devices: null,
    },
  };
}

function traffic(days: 7 | 30, pv: number): StatsViewResponse<"traffic"> {
  return {
    view: "traffic",
    availability: AVAILABILITY,
    state: "ready",
    data: {
      summary: {
        today: { pv: 1, unique: 1 },
        yesterday: { pv: 1, unique: 1 },
        sevenDayTotal: { pv, unique: 3 },
        avgSessionSeconds: 42,
        bounceRate: 10,
        selectedRange: { days, total: { pv, unique: 3 }, avgSessionSeconds: 42, bounceRate: 10 },
      },
      // A distinct chart date per period so a stale write to the chart alone is visible.
      trend: [{ day: days === 30 ? "2026-12-30" : "2026-12-07", pv, unique: 1 }],
      topPages: [{ path: "/pricing", pv, unique: 1, avgTimeSeconds: 10 }],
      devices: [],
      browsers: [],
      sources: [],
      regions: [],
    },
  };
}

function renderPage(view: "overview" | "traffic") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  // A fresh element each time: re-rendering the identical element would be skipped by React.
  const ui = () => (
    <QueryClientProvider client={queryClient}>
      <StatsPage view={view} />
    </QueryClientProvider>
  );
  const result = render(ui());
  return { ...result, rerenderPage: () => result.rerender(ui()) };
}

async function settle(resolve: () => void) {
  await act(async () => {
    resolve();
    await new Promise((done) => setTimeout(done, 15));
  });
}

function pill(id: string): HTMLElement {
  return document.querySelector(`[data-component$="_item-${id}_trailing_control_value"]`) as HTMLElement;
}

beforeEach(() => {
  requests.clear();
  calls.clear();
  mockGetStatsView.mockReset();
  mockGetStatsView.mockImplementation((view: string, period: number) => nextRequest(view, period));
  mockSearchParams = new URLSearchParams("period=7");
});

describe("stats list while the overview is pending", () => {
  it("keeps every entry's name, icon and chevron on one element and only the figures wait", async () => {
    renderPage("overview");

    const buttons = ["오류", "상담", "페이지 이동", "트래픽"].map((name) => screen.getByRole("button", { name: `${name} 통계 보기` }));
    for (const button of buttons) {
      expect(button).toBeVisible();
      expect(button.querySelector('[data-component$="_icon"]')).not.toBeNull();
    }
    expect(screen.getByText("Sentry 미해결 이슈와 발생 추이")).toBeVisible();
    for (const id of ["errors", "inquiries", "funnel", "traffic"]) {
      expect(pill(id).querySelector('[data-slot="stats-value-skeleton"]')).not.toBeNull();
      expect(pill(id)).not.toHaveTextContent("—");
    }

    await settle(() => requestFor("overview", 7).resolve(overview(12, 340)));

    expect(pill("errors")).toHaveTextContent("12");
    expect(pill("inquiries")).toHaveTextContent("340");
    expect(document.querySelector('[data-slot="stats-value-skeleton"]')).toBeNull();
    // The very same row elements are still mounted: no remount, so no enter animation on resolution.
    ["오류", "상담", "페이지 이동", "트래픽"].forEach((name, index) => {
      expect(screen.getByRole("button", { name: `${name} 통계 보기` })).toBe(buttons[index]);
    });
  });

  it("never shows the previous period's figures for the new period, whichever response arrives first", async () => {
    const { rerenderPage } = renderPage("overview");
    await settle(() => requestFor("overview", 7).resolve(overview(7, 70)));
    expect(pill("errors")).toHaveTextContent("7");
    const button = screen.getByRole("button", { name: "오류 통계 보기" });

    mockSearchParams = new URLSearchParams("period=30");
    rerenderPage();
    expect(screen.getByRole("button", { name: "오류 통계 보기" })).toBe(button);
    expect(pill("errors").querySelector('[data-slot="stats-value-skeleton"]')).not.toBeNull();
    expect(pill("inquiries")).not.toHaveTextContent("70");
    expect(pill("errors")).not.toHaveTextContent(/^7$/);

    await settle(() => requestFor("overview", 30).resolve(overview(30, 300)));
    expect(pill("errors")).toHaveTextContent("30");
    expect(pill("inquiries")).toHaveTextContent("300");
  });

  it("ignores a 7-day answer that lands after the 30-day answer already arrived", async () => {
    const { rerenderPage } = renderPage("overview");
    // The 7-day request is still in flight when the period changes; the 30-day one answers first.
    mockSearchParams = new URLSearchParams("period=30");
    rerenderPage();
    expect(mockGetStatsView).toHaveBeenCalledWith("overview", 7);
    expect(mockGetStatsView).toHaveBeenCalledWith("overview", 30);
    await settle(() => requestFor("overview", 30).resolve(overview(30, 300)));
    expect(pill("errors")).toHaveTextContent("30");
    expect(pill("inquiries")).toHaveTextContent("300");

    await settle(() => requestFor("overview", 7).resolve(overview(7, 70)));
    expect(pill("errors")).toHaveTextContent("30");
    expect(pill("inquiries")).toHaveTextContent("300");
    expect(pill("errors")).not.toHaveTextContent(/^7$/);
    expect(document.querySelector('[data-slot="stats-value-skeleton"]')).toBeNull();

    // The late answer was kept for its own period, not dropped or applied to the other one.
    mockSearchParams = new URLSearchParams("period=7");
    rerenderPage();
    expect(pill("errors")).toHaveTextContent("7");
    expect(pill("inquiries")).toHaveTextContent("70");
  });

  it("keeps the 30-day row pending when the 7-day answer lands first", async () => {
    const { rerenderPage } = renderPage("overview");
    mockSearchParams = new URLSearchParams("period=30");
    rerenderPage();

    await settle(() => requestFor("overview", 7).resolve(overview(7, 70)));
    expect(pill("errors").querySelector('[data-slot="stats-value-skeleton"]')).not.toBeNull();
    expect(pill("errors")).not.toHaveTextContent("7");
    expect(pill("inquiries")).not.toHaveTextContent("70");

    await settle(() => requestFor("overview", 30).resolve(overview(30, 300)));
    expect(pill("errors")).toHaveTextContent("30");
    expect(pill("inquiries")).toHaveTextContent("300");
  });

  it("answers a failed overview with dashes and a retry, not a skeleton forever", async () => {
    renderPage("overview");
    await settle(() => requestFor("overview", 7).reject(new Error("boom")));

    expect(await screen.findByText("통계 개요를 불러오지 못했습니다.")).toBeVisible();
    expect(pill("errors")).toHaveTextContent("—");
    expect(document.querySelector('[data-slot="stats-value-skeleton"]')).toBeNull();
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeEnabled();
  });
});

describe("stats report while its detail is pending", () => {
  it("keeps the title, period, metric names and chart area, then fills the figures in place", async () => {
    renderPage("traffic");
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    const pane = screen.getByTestId("detail-pane");

    expect(within(pane).getByRole("combobox", { name: "통계 조회 기간" })).toBeVisible();
    expect(within(pane).getByText("트래픽 통계")).toBeVisible();
    const report = pane.querySelector('[data-slot="stats-report-card"]') as HTMLElement;
    expect(report).toHaveAttribute("aria-busy", "true");
    expect(within(report).getByText(/PostHog 사이트 트래픽 · 최근 7일/)).toBeVisible();
    for (const label of ["오늘 페이지뷰", "오늘 방문자", "7일 페이지뷰", "7일 방문자", "7일 평균 세션", "7일 이탈률"]) {
      expect(within(report).getByText(label)).toBeVisible();
    }
    const chart = report.querySelector('[data-source-component="BarSeries"]') as HTMLElement;
    expect(chart.querySelector('[data-slot="stats-chart-skeleton"]')).not.toBeNull();
    // Variable lists scroll inside a fixed, focusable block: nothing is clipped or hidden.
    const lists = within(report).getAllByRole("region");
    expect(lists.length).toBeGreaterThan(0);
    lists.forEach((list) => expect(list).toHaveAttribute("tabindex", "0"));
    expect(report.querySelectorAll('[data-component$="_metrics"] [data-slot="stats-value-skeleton"]')).toHaveLength(6);
    expect(within(report).queryByText("—")).not.toBeInTheDocument();
    expect(within(report).queryByText("0")).not.toBeInTheDocument();

    await settle(() => requestFor("traffic", 7).resolve(traffic(7, 70)));

    expect(pane.querySelector('[data-slot="stats-report-card"]')).toBe(report);
    expect(report).not.toHaveAttribute("aria-busy");
    expect(report.querySelector('[data-source-component="BarSeries"]')).toBe(chart);
    expect(within(report).getByText("7일 페이지뷰")).toBeVisible();
    expect(report.querySelector('[data-component$="_metrics_range-pv_value"]')).toHaveTextContent("70");
    expect(report.querySelector('[data-slot="stats-value-skeleton"]')).toBeNull();
    expect(within(report).getByText("/pricing")).toBeVisible();
  });

  it("names every report part under the report card that owns it", async () => {
    renderPage("traffic");
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    const pane = screen.getByTestId("detail-pane");
    const report = pane.querySelector('[data-slot="stats-report-card"]') as HTMLElement;
    const owner = report.getAttribute("data-component") as string;
    expect(owner).toMatch(/_traffic_report$/);
    const metrics = report.querySelector('[data-source-component="StatsMetricRows"]') as HTMLElement;
    expect(metrics.getAttribute("data-component")).toBe(`${owner}_metrics`);
    expect(report.querySelector('[data-component$="_metrics_range-pv_value"]')?.getAttribute("data-component"))
      .toBe(`${owner}_metrics_range-pv_value`);
    report.querySelectorAll("[data-component]").forEach((node) => {
      const path = node.getAttribute("data-component") as string;
      if (node !== report) expect(path.startsWith(`${owner}_`)).toBe(true);
      expect(path).not.toMatch(/[A-Z]/);
    });
  });

  it("switches the period without the old figures or a loading swap, and ignores a late old response", async () => {
    mockSearchParams = new URLSearchParams("period=7");
    const { rerenderPage } = renderPage("traffic");
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    await settle(() => requestFor("traffic", 7).resolve(traffic(7, 70)));
    const pane = screen.getByTestId("detail-pane");
    const report = pane.querySelector('[data-slot="stats-report-card"]') as HTMLElement;
    const selector = within(pane).getByRole("combobox", { name: "통계 조회 기간" });
    expect(report.querySelector('[data-component$="_metrics_range-pv_value"]')).toHaveTextContent("70");

    mockSearchParams = new URLSearchParams("period=30");
    rerenderPage();

    expect(within(pane).getByRole("combobox", { name: "통계 조회 기간" })).toBe(selector);
    expect(within(pane).getByText(/PostHog 사이트 트래픽 · 최근 30일/)).toBeVisible();
    expect(within(pane).getByText("30일 페이지뷰")).toBeVisible();
    expect(within(pane).queryByText("70")).not.toBeInTheDocument();
    expect(within(pane).queryByText("7일 페이지뷰")).not.toBeInTheDocument();
    expect(pane.querySelector('[data-component$="_metrics_range-pv_value"] [data-slot="stats-value-skeleton"]')).not.toBeNull();
    expect(pane.querySelector('[data-slot="stats-report-card"]')).toBe(report);
    expect(within(pane).queryByRole("status", { name: "데이터를 불러오는 중" })).toBeInTheDocument();

    await settle(() => requestFor("traffic", 30).resolve(traffic(30, 300)));
    expect(pane.querySelector('[data-component$="_metrics_range-pv_value"]')).toHaveTextContent("300");
  });

  it("ignores a 7-day report answer that lands after the 30-day one, and keeps it for 7 days", async () => {
    const { rerenderPage } = renderPage("traffic");
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    const pane = screen.getByTestId("detail-pane");
    const report = pane.querySelector('[data-slot="stats-report-card"]') as HTMLElement;
    const pv = () => pane.querySelector('[data-component$="_metrics_range-pv_value"]') as HTMLElement;
    const chartDates = () => (pane.querySelector('[data-source-component="BarSeries"]') as HTMLElement).textContent ?? "";

    // The 7-day traffic request is still pending when the period changes and the 30-day one answers first.
    mockSearchParams = new URLSearchParams("period=30");
    rerenderPage();
    expect(mockGetStatsView).toHaveBeenCalledWith("traffic", 7);
    expect(mockGetStatsView).toHaveBeenCalledWith("traffic", 30);
    await settle(() => requestFor("traffic", 30).resolve(traffic(30, 300)));
    expect(pv()).toHaveTextContent("300");

    await settle(() => requestFor("traffic", 7).resolve(traffic(7, 70)));
    expect(pv()).toHaveTextContent("300");
    expect(within(pane).getByText(/PostHog 사이트 트래픽 · 최근 30일/)).toBeVisible();
    expect(within(pane).getByText("30일 페이지뷰")).toBeVisible();
    expect(within(pane).queryByText("70")).not.toBeInTheDocument();
    expect(pane.querySelector('[data-slot="stats-report-card"]')).toBe(report);
    // The chart too keeps the 30-day dates: a late 7-day answer must not overwrite the trend alone.
    expect(chartDates()).toContain("12.30");
    expect(chartDates()).not.toContain("12.07");

    mockSearchParams = new URLSearchParams("period=7");
    rerenderPage();
    expect(pv()).toHaveTextContent("70");
    expect(chartDates()).toContain("12.07");
    expect(chartDates()).not.toContain("12.30");
    expect(within(pane).getByText("7일 페이지뷰")).toBeVisible();
  });

  it("keeps the 30-day report pending when the 7-day answer lands first", async () => {
    const { rerenderPage } = renderPage("traffic");
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    const pane = screen.getByTestId("detail-pane");
    mockSearchParams = new URLSearchParams("period=30");
    rerenderPage();

    await settle(() => requestFor("traffic", 7).resolve(traffic(7, 70)));
    expect(within(pane).queryByText("70")).not.toBeInTheDocument();
    expect(pane.querySelector('[data-component$="_metrics_range-pv_value"] [data-slot="stats-value-skeleton"]')).not.toBeNull();

    await settle(() => requestFor("traffic", 30).resolve(traffic(30, 300)));
    expect(pane.querySelector('[data-component$="_metrics_range-pv_value"]')).toHaveTextContent("300");
  });

  it("ends in a failure card with a retry that refetches, never an endless skeleton", async () => {
    renderPage("traffic");
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    await settle(() => requestFor("traffic", 7).reject(new Error("boom")));

    const pane = screen.getByTestId("detail-pane");
    expect(await within(pane).findByText("통계 데이터를 불러오지 못했습니다.")).toBeVisible();
    expect(pane.querySelector('[data-slot="stats-value-skeleton"]')).toBeNull();
    const calls = mockGetStatsView.mock.calls.length;
    fireEvent.click(within(pane).getByRole("button", { name: "다시 시도" }));
    expect(mockGetStatsView.mock.calls.length).toBeGreaterThan(calls);
  });

  it("shows an empty chart and empty lists as empty, not as a pending skeleton", async () => {
    renderPage("traffic");
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    const empty = traffic(7, 0);
    await settle(() => requestFor("traffic", 7).resolve({ ...empty, data: { ...empty.data!, trend: [], topPages: [] } }));

    const pane = screen.getByTestId("detail-pane");
    expect(within(pane).getByText("데이터가 없습니다.")).toBeVisible();
    expect(within(pane).getAllByText("페이지 데이터가 없습니다.")).toHaveLength(1);
    expect(pane.querySelector('[data-slot="stats-value-skeleton"]')).toBeNull();
    expect(pane.querySelector('[data-slot="stats-chart-skeleton"]')).toBeNull();
  });
});

function inquiries(conversionRate: number | null): StatsViewResponse<"inquiries"> {
  return {
    view: "inquiries",
    availability: AVAILABILITY,
    state: "ready",
    data: {
      summary: {
        today: 1,
        yesterday: 0,
        sevenDayTotal: 5,
        sevenDayAvg: 1,
        thirtyDayTotal: 5,
        conversionRate,
        lastSubmissionAt: null,
        selectedRange: { days: 7, total: 5, average: 1, conversionRate },
      },
      daily: [{ day: "2026-12-01", count: 5 }],
      hourly: [],
      recent: [],
    } as never,
  };
}

describe("stats geometry from pending to loaded", () => {
  it("writes every size class out in full so Tailwind generates it", () => {
    const source = readFileSync(join(__dirname, "..", "StatsReportPanels.tsx"), "utf8");
    // A name built from a template string is invisible to Tailwind's source scan and gets no CSS.
    expect(source).not.toMatch(/\$\{SCALE\}/);
    expect(source).toContain("h-[calc(200px*var(--glint-ui-scale,1))]");
    expect(source).toContain("w-[calc(44px*var(--glint-ui-scale,1))]");
    expect(source).toContain("w-[calc(110px*var(--glint-ui-scale,1))]");
    expect(source).toContain("w-[calc(3.5rem*var(--glint-ui-scale,1))]");
    expect(source).not.toContain("calc(100% - 76px)");
  });

  it("gives the pending skeletons the lists' fixed block and the text's own line height", async () => {
    renderPage("traffic");
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    const pane = screen.getByTestId("detail-pane");
    const viewports = Array.from(pane.querySelectorAll('[data-slot="stats-rows-viewport"]'));
    expect(viewports.length).toBeGreaterThan(0);
    viewports.forEach((viewport) => expect(viewport.className).toContain("h-[calc(200px*var(--glint-ui-scale,1))]"));
    pane.querySelectorAll('[data-slot="stats-value-skeleton"]').forEach((skeleton) => {
      expect(skeleton.className).toContain("h-[1lh]");
      expect(skeleton.className).toContain("w-[calc(44px*var(--glint-ui-scale,1))]");
      // A block, like the loaded text's own line: an inline box aligned to the middle stretches the line.
      expect(skeleton.className.split(" ")).toContain("block");
      expect(skeleton.className).not.toMatch(/inline|align-/);
    });
    await settle(() => requestFor("traffic", 7).resolve(traffic(7, 70)));
    // The same fixed blocks are still there once the rows arrive.
    expect(Array.from(pane.querySelectorAll('[data-slot="stats-rows-viewport"]'))).toEqual(viewports);
  });

  it("keeps the overview pills one fixed size whether pending or loaded", async () => {
    renderPage("overview");
    // Only the colour variant may change on resolution; every size-bearing class stays.
    const sizing = (element: HTMLElement) => element.className.split(" ").filter((token) => !/^(bg|border|text)-status-/.test(token)).join(" ");
    const pending = ["errors", "inquiries", "funnel", "traffic"].map((id) => sizing(pill(id)));
    pending.forEach((className) => {
      expect(className).toContain("w-[calc(3.5rem*var(--glint-ui-scale,1))]");
      expect(className).not.toContain("min-w-");
    });
    const elements = ["errors", "inquiries", "funnel", "traffic"].map((id) => pill(id));

    await settle(() => requestFor("overview", 7).resolve(overview(1234567, 340)));

    ["errors", "inquiries", "funnel", "traffic"].forEach((id, index) => {
      expect(pill(id)).toBe(elements[index]);
      expect(sizing(pill(id))).toBe(pending[index]);
    });
    expect(pill("errors")).toHaveTextContent("1,234,567");
  });

  it("gives the pill's skeleton and its text the same explicit line height and a rem-based width", async () => {
    renderPage("overview");
    const LINE = "calc(0.62rem*var(--glint-ui-scale,1))";
    const skeleton = pill("errors").querySelector('[data-slot="stats-value-skeleton"]') as HTMLElement;
    // The badge's own leading-none is merged away by the text-size override, so neither state may inherit.
    expect(pill("errors").className).not.toContain("leading-none");
    expect(skeleton.className).toContain(`h-[${LINE}]`);
    expect(skeleton.className).not.toContain("1lh");
    expect(skeleton.className).toContain("w-[calc(2.75rem*var(--glint-ui-scale,1))]");

    await settle(() => requestFor("overview", 7).resolve(overview(1234567, 340)));

    const text = pill("errors").querySelector('[data-slot="stats-pill-text"]') as HTMLElement;
    expect(text.className).toContain(`leading-[${LINE}]`);
    expect(text.className).toContain("block");
    // Same explicit height as the skeleton, so the pill is one height pending and loaded.
    expect(text.className).toContain(`h-[${LINE}]`);
    expect(text.className.split(" ")).toContain(`h-[${LINE}]`);
  });

  it("makes the pill block-level so its control wrapper is exactly the pill's height pending and loaded", async () => {
    renderPage("overview");
    // An inline-flex pill sits on the wrapper's text baseline, which adds a strip under it once its text exists.
    const classes = () => pill("inquiries").className.split(" ");
    expect(classes()).toContain("flex");
    expect(classes()).not.toContain("inline-flex");

    await settle(() => requestFor("overview", 7).resolve(overview(12, 340)));

    expect(classes()).toContain("flex");
    expect(classes()).not.toContain("inline-flex");
  });

  it("names the pill and its text from the trailing control that owns them", async () => {
    renderPage("overview");
    await settle(() => requestFor("overview", 7).resolve(overview(1234567, 340)));
    const owner = pill("errors");
    const dataComponent = owner.getAttribute("data-component") as string;
    expect(dataComponent).toMatch(/_item-errors_trailing_control_value$/);
    const text = owner.querySelector('[data-slot="stats-pill-text"]') as HTMLElement;
    expect(text.getAttribute("data-component")).toBe(`${dataComponent}_text`);
  });

  it("reserves the pill's own width in the row, so the subtitle is never under it", () => {
    renderPage("overview");
    const row = screen.getByRole("button", { name: "오류 통계 보기" });
    const reserve = row.querySelector('[data-component$="_trailing"] > span[aria-hidden="true"]') as HTMLElement;
    expect(reserve.className).toContain("w-[calc(3.5rem*var(--glint-ui-scale,1))]");
    expect(reserve.className).not.toContain("41.4px");
    expect(pill("errors").className).toContain("w-[calc(3.5rem*var(--glint-ui-scale,1))]");
  });

  it("lets the subtitle wrap beside the pill's reserve in pending and loaded rows instead of truncating", async () => {
    renderPage("overview");
    const subtitle = () => screen.getByText("상담 문의와 전환 흐름");
    expect(subtitle().className).toContain("[overflow-wrap:anywhere]");
    expect(subtitle().className.split(" ")).not.toContain("truncate");

    await settle(() => requestFor("overview", 7).resolve(overview(12, 340)));

    expect(subtitle().className).toContain("[overflow-wrap:anywhere]");
    expect(subtitle().className.split(" ")).not.toContain("truncate");
  });

  it("keeps every digit of a long figure inside the pill by shrinking its type", async () => {
    renderPage("overview");
    const pendingText = pill("errors").querySelector('[data-slot="stats-value-skeleton"]');
    expect(pendingText).not.toBeNull();

    await settle(() => requestFor("overview", 7).resolve(overview(1234567890123456, 340)));

    const text = pill("errors").querySelector('[data-slot="stats-pill-text"]') as HTMLElement;
    expect(text).toHaveTextContent("1,234,567,890,123,456");
    expect(text.getAttribute("title")).toBe("1,234,567,890,123,456");
    // 21 characters in a pill sized for 8: the type scales by 8/21, nothing is cut off or ellipsised.
    expect(text.style.getPropertyValue("--stats-pill-fit")).toBe("0.381");
    expect(text.className).toContain("var(--stats-pill-fit,1)");
    expect(text.className).toContain("whitespace-nowrap");
    expect(text.className).not.toMatch(/truncate|overflow|text-ellipsis/);
    // A short figure keeps the normal type size.
    const short = pill("inquiries").querySelector('[data-slot="stats-pill-text"]') as HTMLElement;
    expect(short.style.getPropertyValue("--stats-pill-fit")).toBe("");
    expect(short).not.toHaveAttribute("title");
  });

  it.each([
    ["rejected", (view: string) => requestFor(view, 7).reject(new Error("boom")), "통계 데이터를 불러오지 못했습니다."],
    ["unavailable", (view: string) => requestFor(view, 7).resolve({ view, availability: { posthog: "unavailable", sentry: "ready" }, state: "unavailable", data: null }), "데이터 연결이 필요합니다."],
  ])("keeps the inquiry report's frame and its parts when the load ends %s, with the message and retry in the chart's room", async (_name, end, message) => {
    mockSearchParams = new URLSearchParams("period=7");
    renderPage("inquiries" as never);
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    const pane = screen.getByTestId("detail-pane");
    const report = pane.querySelector('[data-slot="stats-report-card"]') as HTMLElement;
    const chart = report.querySelector('[data-source-component="BarSeries"]') as HTMLElement;
    const regions = within(report).getAllByRole("region").length;
    const rows = report.querySelectorAll('[data-slot="stats-rows-viewport"]');
    const conversionNote = report.querySelector('[data-slot="stats-conversion-note"]');
    const frameClass = chart.className;
    const title = within(report).getAllByRole("heading", { level: 3 })[0].textContent;
    expect(chart.querySelector('[data-slot="stats-chart-skeleton"]')).not.toBeNull();
    expect(chart.querySelector('[data-slot="stats-chart-skeleton"]')?.className.split(" ")).toContain("h-[calc(76px_+_1rem)]");
    const valueSlotClass = (report.querySelector('[data-component$="_metrics"] [data-slot="info-row-value"]') as HTMLElement).className;

    await settle(() => end("inquiries"));

    expect((report.querySelector('[data-component$="_metrics"] [data-slot="info-row-value"]') as HTMLElement).className).toBe(valueSlotClass);

    // The same elements, the same classes: nothing is swapped for a shorter card.
    expect(pane.querySelectorAll('[data-slot="stats-report-card"]')).toHaveLength(1);
    expect(pane.querySelector('[data-slot="stats-report-card"]')).toBe(report);
    expect(report.querySelector('[data-source-component="BarSeries"]')).toBe(chart);
    expect(chart.className).toBe(frameClass);
    expect(within(report).getAllByRole("heading", { level: 3 })[0].textContent).toBe(title);
    expect(report.querySelector('[data-slot="stats-conversion-note"]')).toBe(conversionNote);
    expect(Array.from(report.querySelectorAll('[data-slot="stats-rows-viewport"]'))).toEqual(Array.from(rows));
    rows.forEach((row) => expect(row.className).toContain("h-[calc(200px*var(--glint-ui-scale,1))]"));
    expect(report).not.toHaveAttribute("aria-busy");
    // No leftover skeleton and no blank values: every figure reads as a dash on its own line.
    expect(report.querySelector('[data-slot="stats-value-skeleton"], [data-slot="stats-chart-skeleton"], [data-slot="stats-row-skeleton"]')).toBeNull();
    expect(report.querySelectorAll('[data-component$="_metrics"] [data-slot="info-row-value"]')).toHaveLength(6);
    report.querySelectorAll('[data-component$="_metrics"] [data-slot="info-row-value"]').forEach((value) => expect(value).toHaveTextContent("—"));
    // The message and the retry sit in the chart's frame, in the box its skeleton filled, and keep scrolling inside it.
    const slot = chart.querySelector('[data-slot="stats-report-status"]') as HTMLElement;
    expect(slot.getAttribute("data-component")).toMatch(/_inquiries_unavailable$/);
    // The frame is one fixed height (1.5rem padding + this box: 116px = 24 + 92 at a 16px root) as pending, so a taller message scrolls inside.
    expect(chart.className.split(" ")).toContain("h-[calc(76px_+_2.5rem)]");
    expect(chart.className).not.toMatch(/min-h-|flex-1/);
    expect(slot.className.split(" ")).toContain("h-[calc(76px_+_1rem)]");
    expect(slot.className).not.toMatch(/min-h-|h-full/);
    expect(slot.className).toContain("overflow-y-auto");
    // Every figure's slot keeps one width: the dash fills the skeleton's width, right-aligned.
    report.querySelectorAll('[data-component$="_metrics"] [data-slot="info-row-value"]').forEach((value) => {
      expect(value.className).toContain("flex-1");
      expect(value.querySelector('[data-slot="info-row-value-text"]')?.className).toContain("justify-end");
      const dash = value.querySelector('[data-slot="stats-value-dash"]') as HTMLElement;
      expect(dash.className).toContain("w-[calc(44px*var(--glint-ui-scale,1))]");
      expect(dash.className).toContain("text-right");
    });
    expect(slot).toHaveAttribute("tabindex", "0");
    expect(within(report).getAllByRole("region")).toHaveLength(regions + 1);
    expect(within(slot).getByText(message)).toBeVisible();
    expect(within(slot).getByText("서버에 설정된 Sentry/PostHog 연결 상태를 확인해 주세요.")).toBeVisible();
    const calls = mockGetStatsView.mock.calls.length;
    fireEvent.click(within(slot).getByRole("button", { name: "다시 시도" }));
    expect(mockGetStatsView.mock.calls.length).toBeGreaterThan(calls);
  });

  it.each([null, 12.5])("reserves the conversion note's room from pending through loaded (rate %s)", async (rate) => {
    mockSearchParams = new URLSearchParams("period=7");
    renderPage("inquiries" as never);
    await settle(() => requestFor("overview", 7).resolve(overview(0, 0)));
    const pane = screen.getByTestId("detail-pane");
    const slot = pane.querySelector('[data-slot="stats-conversion-note"]') as HTMLElement;
    const chart = pane.querySelector('[data-source-component="BarSeries"]') as HTMLElement;
    expect(slot).not.toBeNull();
    expect(slot.className).toContain("h-[calc(88px*var(--glint-ui-scale,1))]");
    expect(slot.textContent).toBe("");
    const before = chart.previousElementSibling;

    await settle(() => requestFor("inquiries", 7).resolve(inquiries(rate)));

    expect(pane.querySelector('[data-slot="stats-conversion-note"]')).toBe(slot);
    expect(slot.className).toContain("h-[calc(88px*var(--glint-ui-scale,1))]");
    expect(chart.previousElementSibling).toBe(before);
    if (rate === null) {
      expect(within(slot).getByText(/전환율을 집계할 수 없습니다/)).toBeVisible();
      expect(slot).toHaveAttribute("tabindex", "0");
    } else {
      expect(slot.textContent).toBe("");
    }
  });
});
