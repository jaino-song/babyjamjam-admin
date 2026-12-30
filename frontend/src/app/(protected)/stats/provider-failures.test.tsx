import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { getCurrentUser } from "@/lib/auth/cookies";
import * as posthog from "@/lib/observability/posthog";
import { getSummary as getSentrySummary } from "@/lib/observability/sentry";
import StatsPage from "./page";
import { retryOverviewStat } from "./_components/retry-overview-stat";
import TrafficDetailPage from "./traffic/page";
import FunnelDetailPage from "./funnel/page";
import InquiriesDetailPage from "./inquiries/page";
import { resolveServerTree } from "@/features/stats/resolve-server-tree";

const resolved = async (page: Promise<React.ReactNode>) => resolveServerTree(await page);

const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({
  redirect: jest.fn(() => { throw new Error("redirect"); }),
  useRouter: () => ({ refresh: mockRefresh }),
}));
jest.mock("@/lib/auth/cookies", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/observability/posthog", () => ({
  getInquiriesSummary: jest.fn(), getInquiriesDailyTrend: jest.fn(),
  getInquiriesHourlyToday: jest.fn(), getRecentInquiries: jest.fn(), getInquiriesByBranch: jest.fn(),
  getFunnelSummary: jest.fn(), getTrafficSummary: jest.fn(), getTrafficTrend: jest.fn(),
  getTopPages: jest.fn(), getDeviceBreakdown: jest.fn(), getBrowserBreakdown: jest.fn(),
  getSourceBreakdown: jest.fn(), getRegionBreakdown: jest.fn(),
  getPageNavSummary: jest.fn(), getPagesDetail: jest.fn(), getEntryPages: jest.fn(),
  getExitPages: jest.fn(), getPageTransitions: jest.fn(),
  formatRelativeKo: () => "방금 전", isPostHogConfigured: () => true,
}));
jest.mock("@/lib/observability/sentry", () => ({
  getSummary: jest.fn(), isSentryConfigured: () => true,
  formatSentryRelativeTime: () => "방금 전",
}));

const trafficQueries = [
  posthog.getTrafficSummary, posthog.getTrafficTrend, posthog.getTopPages,
  posthog.getDeviceBreakdown, posthog.getBrowserBreakdown,
  posthog.getSourceBreakdown, posthog.getRegionBreakdown,
];
const funnelQueries = [
  posthog.getPageNavSummary, posthog.getPagesDetail, posthog.getEntryPages,
  posthog.getExitPages, posthog.getPageTransitions, posthog.getFunnelSummary,
];
const overviewQueries = [
  posthog.getInquiriesSummary, posthog.getInquiriesDailyTrend, posthog.getFunnelSummary,
  posthog.getTrafficSummary, posthog.getTopPages, posthog.getDeviceBreakdown,
];
// A failed provider request is a final "조회 실패" value, never a skeleton that reads as loading.
const failures = (container: HTMLElement) => container.querySelectorAll('[data-slot="stat-metric"][data-state="failed"]');
const skeletons = (container: HTMLElement) => container.querySelectorAll('[data-slot="skeleton"]');

function setup() {
  jest.mocked(getCurrentUser).mockResolvedValue({ role: "owner" } as never);
  jest.mocked(getSentrySummary).mockResolvedValue({
    openCount: 17, newIn24h: 0, severity: { critical: 0, error: 0, warning: 0, info: 0 },
    topIssue: null, totalEvents7d: 0, affectedUsers: 0, lastErrorAt: null, sparkline7d: [],
    selectedRange: { days: 7, totalEvents: 0, affectedUsers: 0, sparkline: [] },
  });
  jest.mocked(posthog.getInquiriesSummary).mockResolvedValue({
    today: 12, yesterday: 3, sevenDayTotal: 42, sevenDayAvg: 6, thirtyDayTotal: 42,
    lastSubmissionAt: null, conversionRate: 25,
    selectedRange: { days: 7, total: 42, average: 6, conversionRate: 25 },
  });
  jest.mocked(posthog.getTrafficSummary).mockResolvedValue({
    today: { pv: 123, unique: 45 }, yesterday: { pv: 100, unique: 40 },
    sevenDayTotal: { pv: 456, unique: 100 }, avgSessionSeconds: 60, bounceRate: 20,
    selectedRange: { days: 7, total: { pv: 456, unique: 100 }, avgSessionSeconds: 60, bounceRate: 20 },
  });
  jest.mocked(posthog.getPageNavSummary).mockResolvedValue({
    activePages: 2, totalPv: 456, avgPvPerPage: 228, avgBouncePct: 20,
  });
  jest.mocked(posthog.getFunnelSummary).mockResolvedValue({
    steps: [], conversionRate: 0, biggestDropStep: null, completedConversions: 0, totalEntries: 0,
  });
  jest.mocked(posthog.getInquiriesDailyTrend).mockResolvedValue([]);
  jest.mocked(posthog.getInquiriesHourlyToday).mockResolvedValue([]);
  jest.mocked(posthog.getRecentInquiries).mockResolvedValue([]);
  jest.mocked(posthog.getInquiriesByBranch).mockResolvedValue([]);
  jest.mocked(posthog.getTrafficTrend).mockResolvedValue([
    { day: new Date().toISOString().slice(0, 10), pv: 123, unique: 45 },
  ]);
  jest.mocked(posthog.getTopPages).mockResolvedValue([{ path: "/QA-prices", pv: 100, unique: 40, avgTimeSeconds: 30 }]);
  jest.mocked(posthog.getDeviceBreakdown).mockResolvedValue([{ deviceType: "Mobile", count: 80, pct: 80 }]);
  jest.mocked(posthog.getBrowserBreakdown).mockResolvedValue([{ browser: "QA-browser", count: 50, pct: 50 }]);
  jest.mocked(posthog.getSourceBreakdown).mockResolvedValue([]);
  jest.mocked(posthog.getRegionBreakdown).mockResolvedValue([]);
  jest.mocked(posthog.getPagesDetail).mockResolvedValue([]);
  jest.mocked(posthog.getEntryPages).mockResolvedValue([]);
  jest.mocked(posthog.getExitPages).mockResolvedValue([]);
  jest.mocked(posthog.getPageTransitions).mockResolvedValue([]);
}

describe("PostHog failures across statistics routes", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setup();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ["overview", StatsPage, posthog.getTrafficSummary, "desktop_stats_page_hero"],
    ["traffic", TrafficDetailPage, posthog.getTrafficSummary, "desktop_stats-traffic_page_hero"],
    ["funnel", FunnelDetailPage, posthog.getPageNavSummary, "desktop_stats-funnel_page_hero"],
    ["inquiries", InquiriesDetailPage, posthog.getInquiriesSummary, "desktop_stats-inquiries_page_hero"],
  ] as const)("places the %s error directly between the hero and period selector", async (_name, Page, query, hero) => {
    jest.mocked(query).mockRejectedValue(new Error("failed"));
    render(await resolved(Page({})));

    const error = screen.getByRole("alert");
    expect(error).toHaveAttribute("data-size", "inline");
    // The inquiries page keeps its streamed content in one body element that owns the page intro, so
    // the hero is the sibling before that body rather than before the error itself.
    const beforeError = error.previousElementSibling ?? error.parentElement?.previousElementSibling;
    expect(beforeError).toHaveAttribute("data-component", hero);
    expect(error.nextElementSibling).toBe(screen.getByLabelText("통계 기간 선택"));
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeInTheDocument();
  });

  it.each([
    ["overview", StatsPage, overviewQueries],
    ["traffic", TrafficDetailPage, trafficQueries],
    ["funnel", FunnelDetailPage, funnelQueries],
  ] as const)("keeps the %s layout when every PostHog query rejects", async (_name, Page, queries) => {
    for (const query of queries) jest.mocked(query).mockRejectedValue(new Error("private provider payload"));
    const { container } = render(await resolved(Page({})));
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveAttribute("data-size", "inline");
    expect(failures(container).length).toBeGreaterThanOrEqual(10);
    expect(console.error).toHaveBeenCalledTimes(queries.length);
    expect(console.error).toHaveBeenCalledWith("PostHog statistics are unavailable");
    expect(container).not.toHaveTextContent("private provider payload");
  });

  it("turns only the failed metric into a final 조회 실패 with its own retry, keeps the sibling, and recovers on retry", async () => {
    jest.mocked(posthog.getTrafficSummary).mockResolvedValue({
      today: { pv: 7, unique: 3 }, yesterday: { pv: 5, unique: 2 },
      sevenDayTotal: { pv: 30, unique: 9 }, avgSessionSeconds: 60, bounceRate: 20,
      selectedRange: { days: 7, total: { pv: 30, unique: 9 }, avgSessionSeconds: 60, bounceRate: 20 },
    });
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValueOnce(new Error("private provider payload"));
    const first = render(await resolved(StatsPage({})));

    const count = first.container.querySelector('[data-component="desktop_stats_page_grid_inner_panel-inquiries-count"]') as HTMLElement;
    const pageviews = first.container.querySelector('[data-component="desktop_stats_page_grid_inner_panel-traffic-pv"]') as HTMLElement;
    // The failed metric is final: an explicit failure with a retry, not a skeleton or a false zero.
    expect(within(count).getByText("조회 실패")).toBeInTheDocument();
    expect(count).not.toHaveTextContent("12");
    expect(count).not.toHaveTextContent(/^0/);
    expect(skeletons(first.container)).toHaveLength(0);
    // The sibling metric that succeeded keeps its real value and shows no failure.
    expect(within(pageviews).getByText("7")).toBeInTheDocument();
    expect(within(pageviews).queryByText("조회 실패")).not.toBeInTheDocument();
    expect(screen.getByText("17")).toBeInTheDocument();
    expect(console.error).toHaveBeenCalledWith("PostHog statistics are unavailable");
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(first.container).not.toHaveTextContent("private provider payload");

    // Retry re-runs only the failed request. The sibling's provider now fails, which must not
    // matter because it is never re-fetched.
    jest.mocked(posthog.getTrafficSummary).mockRejectedValue(new Error("sibling would fail now"));
    jest.mocked(posthog.getInquiriesSummary).mockClear();
    jest.mocked(posthog.getTrafficSummary).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" }));
    expect(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" })).toBeDisabled();
    await waitFor(() => expect(count).toHaveTextContent("12"));
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(posthog.getInquiriesSummary).toHaveBeenCalledTimes(1);
    expect(posthog.getTrafficSummary).not.toHaveBeenCalled();
    expect(within(pageviews).getByText("7")).toBeInTheDocument();
    expect(within(pageviews).queryByText("조회 실패")).not.toBeInTheDocument();
    expect(within(count).queryByText("조회 실패")).not.toBeInTheDocument();
    // The other two slots of the recovered request are filled in too, and the banner is gone.
    expect(first.container).toHaveTextContent("↑ 300% vs 어제");
    expect(first.container).toHaveTextContent("평균 6.0");
    expect(failures(first.container)).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a metric failed, with its button usable again, when its own retry fails and leaves siblings alone", async () => {
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValue(new Error("still down"));
    const { container } = render(await resolved(StatsPage({})));
    const pageviews = container.querySelector('[data-component="desktop_stats_page_grid_inner_panel-traffic-pv"]') as HTMLElement;
    jest.mocked(posthog.getTrafficSummary).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" })).toBeEnabled());
    const count = container.querySelector('[data-component="desktop_stats_page_grid_inner_panel-inquiries-count"]') as HTMLElement;
    expect(within(count).getByText("조회 실패")).toBeInTheDocument();
    expect(count).not.toHaveTextContent("12");
    expect(posthog.getTrafficSummary).not.toHaveBeenCalled();
    expect(within(pageviews).getByText("123")).toBeInTheDocument();
    expect(skeletons(container)).toHaveLength(0);
  });

  it("lets the banner retry only the requests that are still failed", async () => {
    jest.mocked(posthog.getTopPages).mockRejectedValueOnce(new Error("failed"));
    jest.mocked(posthog.getDeviceBreakdown).mockRejectedValueOnce(new Error("failed"));
    const { container } = render(await resolved(StatsPage({})));
    jest.mocked(posthog.getTopPages).mockClear();
    jest.mocked(posthog.getDeviceBreakdown).mockClear();
    jest.mocked(posthog.getTrafficSummary).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByText("/QA-prices")).toBeInTheDocument();
    expect(container).toHaveTextContent("Mobile 80%");
    expect(posthog.getTopPages).toHaveBeenCalledTimes(1);
    expect(posthog.getDeviceBreakdown).toHaveBeenCalledTimes(1);
    expect(posthog.getTrafficSummary).not.toHaveBeenCalled();
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(failures(container)).toHaveLength(0);
  });

  it("keeps the banner's row in place, hidden from assistive tech, after the last failure recovers", async () => {
    jest.mocked(posthog.getTopPages).mockRejectedValueOnce(new Error("failed"));
    const { container } = render(await resolved(StatsPage({})));
    const alertRow = screen.getByRole("alert");
    const hero = alertRow.previousElementSibling;
    const selector = alertRow.nextElementSibling;
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    const reserved = container.querySelector('[data-slot="query-error-reserved"]') as HTMLElement;
    expect(reserved).toBeInTheDocument();
    expect(reserved).toHaveAttribute("aria-hidden", "true");
    expect(reserved).toHaveClass("invisible");
    expect(reserved).toHaveAttribute("inert");
    // Same slot in the flow, and a copy of the banner so it occupies the identical box.
    expect(reserved.previousElementSibling).toBe(hero);
    expect(reserved.nextElementSibling).toBe(selector);
    expect(reserved).toHaveTextContent("통계를 불러오지 못했습니다");
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
  });

  it("does not reserve a banner row when nothing ever failed", async () => {
    const { container } = render(await resolved(StatsPage({})));
    expect(container.querySelector('[data-slot="query-error-reserved"]')).not.toBeInTheDocument();
  });

  it("keeps the row after a route refresh recovers a non-scoped statistics page", async () => {
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValue(new Error("failed"));
    const { container, rerender } = render(await resolved(InquiriesDetailPage({})));
    const alertRow = screen.getByRole("alert");
    const hero = alertRow.previousElementSibling;
    const selector = alertRow.nextElementSibling;
    jest.mocked(posthog.getInquiriesSummary).mockResolvedValue({
      today: 1, yesterday: 1, sevenDayTotal: 1, sevenDayAvg: 1, thirtyDayTotal: 1,
      lastSubmissionAt: null, conversionRate: 1,
      selectedRange: { days: 7, total: 1, average: 1, conversionRate: 1 },
    });
    rerender(await resolved(InquiriesDetailPage({})));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const reserved = container.querySelector('[data-slot="query-error-reserved"]') as HTMLElement;
    expect(reserved.previousElementSibling).toBe(hero);
    expect(reserved.nextElementSibling).toBe(selector);
  });

  it("starts retry state clean for a newer server render of the same period", async () => {
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValueOnce(new Error("failed"));
    const { container, rerender } = render(await resolved(StatsPage({})));
    const count = () => container.querySelector('[data-component="desktop_stats_page_grid_inner_panel-inquiries-count"]') as HTMLElement;
    fireEvent.click(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" }));
    await waitFor(() => expect(count()).toHaveTextContent("12"));

    // A newer server render carries a newer value: it must not be masked by the recovered 12.
    jest.mocked(posthog.getInquiriesSummary).mockResolvedValue({
      today: 13, yesterday: 3, sevenDayTotal: 42, sevenDayAvg: 6, thirtyDayTotal: 42,
      lastSubmissionAt: null, conversionRate: 25,
      selectedRange: { days: 7, total: 42, average: 6, conversionRate: 25 },
    });
    rerender(await resolved(StatsPage({})));
    expect(count()).toHaveTextContent("13");
    expect(count()).not.toHaveTextContent("12");

    // And a newer render that fails again shows its failure and banner, not the recovered 12.
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValue(new Error("failed again"));
    rerender(await resolved(StatsPage({})));
    expect(within(count()).getByText("조회 실패")).toBeInTheDocument();
    expect(count()).not.toHaveTextContent("12");
    expect(count()).not.toHaveTextContent("13");
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("keeps the same banner row mounted when a same-period refresh arrives after a retry recovery", async () => {
    jest.mocked(posthog.getTopPages).mockRejectedValueOnce(new Error("failed"));
    const { container, rerender } = render(await resolved(StatsPage({})));
    const hero = screen.getByRole("alert").previousElementSibling;
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    const reserved = container.querySelector('[data-slot="query-error-reserved"]') as HTMLElement;
    const selector = reserved.nextElementSibling;

    rerender(await resolved(StatsPage({})));
    const after = container.querySelector('[data-slot="query-error-reserved"]');
    expect(after).toBe(reserved);
    expect(after?.previousElementSibling).toBe(hero);
    expect(after?.nextElementSibling).toBe(selector);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(failures(container)).toHaveLength(0);

    // A later render that fails again takes over the same row.
    jest.mocked(posthog.getTopPages).mockRejectedValue(new Error("failed again"));
    rerender(await resolved(StatsPage({})));
    expect(screen.getByRole("alert").previousElementSibling).toBe(hero);
    expect(screen.getByRole("alert").nextElementSibling).toBe(selector);
    expect(container.querySelector('[data-slot="query-error-reserved"]')).not.toBeInTheDocument();
  });

  it("ignores a retry that finishes after a newer server render arrived", async () => {
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValueOnce(new Error("failed"));
    const { container, rerender } = render(await resolved(StatsPage({})));
    const count = () => container.querySelector('[data-component="desktop_stats_page_grid_inner_panel-inquiries-count"]') as HTMLElement;
    let finish: (value: Awaited<ReturnType<typeof posthog.getInquiriesSummary>>) => void = () => undefined;
    jest.mocked(posthog.getInquiriesSummary).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" }));

    jest.mocked(posthog.getInquiriesSummary).mockRejectedValue(new Error("failed again"));
    rerender(await resolved(StatsPage({})));
    expect(within(count()).getByText("조회 실패")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" })).toBeEnabled();

    await act(async () => {
      finish({
        today: 99, yesterday: 3, sevenDayTotal: 42, sevenDayAvg: 6, thirtyDayTotal: 42,
        lastSubmissionAt: null, conversionRate: 25,
        selectedRange: { days: 7, total: 42, average: 6, conversionRate: 25 },
      });
    });
    expect(within(count()).getByText("조회 실패")).toBeInTheDocument();
    expect(count()).not.toHaveTextContent("99");
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("keeps a newer render's recovered value when a retry from an older render of the same period finishes late", async () => {
    const summaryOf = (today: number) => ({
      today, yesterday: 3, sevenDayTotal: 42, sevenDayAvg: 6, thirtyDayTotal: 42,
      lastSubmissionAt: null, conversionRate: 25,
      selectedRange: { days: 7 as const, total: 42, average: 6, conversionRate: 25 },
    });
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValueOnce(new Error("failed"));
    const { container, rerender } = render(await resolved(StatsPage({})));
    const count = () => container.querySelector('[data-component="desktop_stats_page_grid_inner_panel-inquiries-count"]') as HTMLElement;
    let finishOld: (value: ReturnType<typeof summaryOf>) => void = () => undefined;
    jest.mocked(posthog.getInquiriesSummary).mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" }));

    // A newer render of the same period fails again, and its own retry recovers with 23.
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValueOnce(new Error("failed again"));
    rerender(await resolved(StatsPage({})));
    jest.mocked(posthog.getInquiriesSummary).mockResolvedValueOnce(summaryOf(23));
    fireEvent.click(screen.getByRole("button", { name: "오늘 상담 신청 다시 시도" }));
    await waitFor(() => expect(count()).toHaveTextContent("23"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => { finishOld(summaryOf(99)); });
    expect(count()).toHaveTextContent("23");
    expect(count()).not.toHaveTextContent("99");
    expect(within(count()).queryByText("조회 실패")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(failures(container)).toHaveLength(0);
  });

  it("refuses a direct retry request from a non-owner without querying the provider", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue({ role: "staff" } as never);
    await expect(retryOverviewStat(7, "inquiries")).resolves.toBeNull();
    await expect(retryOverviewStat(7, "traffic")).resolves.toBeNull();
    expect(posthog.getInquiriesSummary).not.toHaveBeenCalled();
    expect(posthog.getTrafficSummary).not.toHaveBeenCalled();
  });

  it("rejects an unknown request name or an invalid period", async () => {
    await expect(retryOverviewStat(7, "nope")).resolves.toBeNull();
    await expect(retryOverviewStat(14, "inquiries")).resolves.toBeNull();
    expect(posthog.getInquiriesSummary).not.toHaveBeenCalled();
  });

  it.each([
    ["a KPI value", InquiriesDetailPage, posthog.getInquiriesSummary, "오늘 다시 시도"],
  ] as const)("gives %s a labelled retry that refreshes once", async (_name, Page, query, buttonName) => {
    jest.mocked(query).mockRejectedValue(new Error("failed"));
    render(await resolved(Page({})));
    fireEvent.click(screen.getByRole("button", { name: buttonName }));
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it("preserves Sentry values while the overview PostHog batch fails", async () => {
    for (const query of overviewQueries) jest.mocked(query).mockRejectedValue(new Error("failed"));
    render(await resolved(StatsPage({})));
    expect(screen.getByText("17")).toBeInTheDocument();
    expect(getSentrySummary).toHaveBeenCalledWith({ statsPeriod: "7d" });
  });

  it("keeps the traffic chart and top pages when the independent summary fails", async () => {
    jest.mocked(posthog.getTrafficSummary).mockRejectedValue(new Error("failed"));
    const { container } = render(await resolved(TrafficDetailPage({})));
    expect(screen.getByText("/QA-prices")).toBeInTheDocument();
    expect(container.querySelector('svg[viewBox="0 0 1100 200"]')).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "100" })).toBeInTheDocument();
    expect(failures(container)).toHaveLength(6); // Five KPI values and the missing share denominator.
  });

  it("keeps browsers visible when only devices fail", async () => {
    jest.mocked(posthog.getDeviceBreakdown).mockRejectedValue(new Error("failed"));
    const { container } = render(await resolved(TrafficDetailPage({})));
    expect(screen.getByText("QA-browser")).toBeInTheDocument();
    expect(failures(container)).toHaveLength(1);
  });

  it("keeps device values visible when only browsers fail", async () => {
    jest.mocked(posthog.getBrowserBreakdown).mockRejectedValue(new Error("failed"));
    const { container } = render(await resolved(TrafficDetailPage({})));
    expect(screen.getByText(/80% · 80/)).toBeInTheDocument();
    expect(failures(container)).toHaveLength(1);
  });

  it.each(trafficQueries.map((query, index) => [index, query] as const))(
    "contains traffic query failure %s without losing the layout", async (_index, query) => {
      jest.mocked(query).mockRejectedValue(new Error("failed"));
      const { container } = render(await resolved(TrafficDetailPage({})));
      expect(screen.getByRole("heading", { name: "사이트 트래픽" })).toBeInTheDocument();
      expect(failures(container).length).toBeGreaterThan(0);
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    },
  );

  it.each(funnelQueries.map((query, index) => [index, query] as const))(
    "contains funnel query failure %s and preserves healthy sections", async (_index, query) => {
      jest.mocked(query).mockRejectedValue(new Error("failed"));
      const { container } = render(await resolved(FunnelDetailPage({})));
      expect(screen.getByRole("heading", { level: 1, name: "페이지 이동 통계" })).toBeInTheDocument();
      expect(failures(container).length).toBeGreaterThan(0);
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    },
  );

  it.each(overviewQueries.map((query, index) => [index, query] as const))(
    "contains overview query failure %s and preserves Sentry", async (_index, query) => {
      jest.mocked(query).mockRejectedValue(new Error("failed"));
      const { container } = render(await resolved(StatsPage({})));
      expect(screen.getByText("17")).toBeInTheDocument();
      expect(failures(container).length).toBeGreaterThan(0);
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    },
  );

  it.each([StatsPage, TrafficDetailPage, FunnelDetailPage])("renders successful results without failure placeholders", async (Page) => {
    const { container } = render(await resolved(Page({})));
    expect(failures(container)).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("keeps successful zero activity as empty data rather than an error", async () => {
    jest.mocked(posthog.getTopPages).mockResolvedValue([]);
    render(await resolved(TrafficDetailPage({})));
    expect(screen.getAllByText("데이터 없음").length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("still propagates unrelated Sentry failures to the existing error boundary", async () => {
    jest.mocked(getSentrySummary).mockRejectedValue(new Error("Sentry failure"));
    await expect(StatsPage({})).rejects.toThrow("Sentry failure");
  });
});
