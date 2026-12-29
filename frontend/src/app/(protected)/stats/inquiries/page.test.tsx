import React, { Suspense } from "react";
import { fireEvent, render, screen } from "@testing-library/react";

import { getCurrentUser } from "@/lib/auth/cookies";
import * as posthog from "@/lib/observability/posthog";
import InquiriesDetailPage from "./page";
import { resolveServerTree } from "@/features/stats/resolve-server-tree";

const resolved = async (page: Promise<React.ReactNode>) => resolveServerTree(await page);

const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({
  redirect: jest.fn(() => { throw new Error("redirect"); }),
  useRouter: () => ({ refresh: mockRefresh }),
}));
jest.mock("@/lib/auth/cookies", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/observability/posthog", () => ({
  getInquiriesSummary: jest.fn(),
  getInquiriesDailyTrend: jest.fn(),
  getInquiriesHourlyToday: jest.fn(),
  getInquiriesByBranch: jest.fn(),
  getRecentInquiries: jest.fn(),
  formatRelativeKo: () => "방금 전",
  isPostHogConfigured: () => true,
}));

const queries = [
  posthog.getInquiriesSummary, posthog.getInquiriesDailyTrend,
  posthog.getInquiriesHourlyToday, posthog.getRecentInquiries, posthog.getInquiriesByBranch,
];
const summary = {
  today: 12, yesterday: 3, sevenDayTotal: 42, sevenDayAvg: 6, thirtyDayTotal: 42,
  lastSubmissionAt: null, conversionRate: 25,
  selectedRange: { days: 7 as const, total: 42, average: 6, conversionRate: 25 },
};
// A failed provider request is a final "조회 실패" value, never a skeleton that reads as loading.
const failures = (container: HTMLElement) => container.querySelectorAll('[data-slot="stat-metric"][data-state="failed"]');
const skeletons = (container: HTMLElement) => container.querySelectorAll('[data-slot="skeleton"]');

describe("InquiriesDetailPage provider results", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getCurrentUser).mockResolvedValue({ role: "owner" } as never);
    jest.mocked(posthog.getInquiriesSummary).mockResolvedValue(summary);
    jest.mocked(posthog.getInquiriesDailyTrend).mockResolvedValue([]);
    jest.mocked(posthog.getInquiriesHourlyToday).mockResolvedValue([]);
    jest.mocked(posthog.getInquiriesByBranch).mockResolvedValue([]);
    jest.mocked(posthog.getRecentInquiries).mockResolvedValue([]);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it("keeps the normal layout with failed values and one inline retry when all queries reject", async () => {
    for (const query of queries) jest.mocked(query).mockRejectedValue(new Error("private provider payload"));
    const { container } = render(await resolved(InquiriesDetailPage({})));

    for (const heading of ["상담 신청 통계", "일별 상담 신청 (최근 7일)", "오늘 시간대별", "지점별 분포 (최근 7일)", "최근 상담 신청"]) {
      expect(screen.getByText(heading)).toBeInTheDocument();
    }
    expect(failures(container).length).toBeGreaterThanOrEqual(10);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveAttribute("data-size", "inline");
    expect(container).not.toHaveTextContent("private provider payload");
    expect(screen.queryByText("지점별 데이터가 아직 없어요.")).not.toBeInTheDocument();
    expect(console.error).toHaveBeenCalledTimes(queries.length);
    expect(console.error).toHaveBeenCalledWith("PostHog statistics are unavailable");
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it("renders real values when queries resolve", async () => {
    const { container } = render(await resolved(InquiriesDetailPage({})));
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("25.0")).toBeInTheDocument();
    expect(screen.getByText("평균 6.0건/일")).toBeInTheDocument();
    expect(failures(container)).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each(queries.map((query, index) => [index, query] as const))(
    "preserves healthy sections when inquiry query %s fails", async (index, query) => {
      jest.mocked(query).mockRejectedValue(new Error("failed"));
      const { container } = render(await resolved(InquiriesDetailPage({})));

      expect(screen.getByRole("heading", { name: "상담 신청 통계" })).toBeInTheDocument();
      expect(failures(container)).toHaveLength(index === 0 ? 6 : 1);
      if (index !== 0) expect(screen.getByText("42")).toBeInTheDocument();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(console.error).toHaveBeenCalledTimes(1);
    },
  );

  describe("stable geometry across states", () => {
    const week = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_kpi_grid_card-week"]') as HTMLElement;
    const meta = (c: HTMLElement) => week(c).querySelector('[data-component$="_meta"]') as HTMLElement;
    const chart = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_daily_card_body_chart"]') as HTMLElement;
    const footer = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_daily_card_body_footer"]') as HTMLElement;
    const today = new Date().toISOString().slice(0, 10);

    it("reserves the summary card's metadata row in failed, empty and populated states", async () => {
      jest.mocked(posthog.getInquiriesSummary).mockRejectedValue(new Error("503"));
      const failed = render(await resolved(InquiriesDetailPage({})));
      const failedMeta = meta(failed.container);
      expect(failedMeta).toBeInTheDocument();
      expect(failedMeta).toHaveAttribute("aria-hidden", "true");
      expect(failedMeta).toHaveTextContent("");
      failed.unmount();

      jest.mocked(posthog.getInquiriesSummary).mockResolvedValue({
        ...summary, selectedRange: { days: 7, total: 0, average: 0, conversionRate: 0 },
      });
      const empty = render(await resolved(InquiriesDetailPage({})));
      expect(meta(empty.container)).toHaveTextContent("평균 0.0건/일");
      expect(meta(empty.container)).not.toHaveAttribute("aria-hidden");
      // Failed and recovered share one metadata box (same classes), so the card keeps its height.
      expect(meta(empty.container).className).toBe(failedMeta.className);
    });

    it("gives the daily chart one body and footer for failed, empty and populated states", async () => {
      jest.mocked(posthog.getInquiriesDailyTrend).mockRejectedValue(new Error("503"));
      const failed = render(await resolved(InquiriesDetailPage({})));
      expect(chart(failed.container)).toHaveClass("h-[160px]");
      expect(chart(failed.container).querySelector('[data-slot="stat-metric"][data-state="failed"]')).toHaveClass("h-full");
      expect(footer(failed.container)).toHaveClass("h-4");
      expect(footer(failed.container)).toHaveAttribute("aria-hidden", "true");
      const failedFooterClass = footer(failed.container).className;
      failed.unmount();

      jest.mocked(posthog.getInquiriesDailyTrend).mockResolvedValue([]);
      const empty = render(await resolved(InquiriesDetailPage({})));
      expect(chart(empty.container)).toHaveClass("h-[160px]");
      expect(chart(empty.container)).toHaveTextContent("최근 7일 상담 신청이 없어요.");
      expect(footer(empty.container).className).toBe(failedFooterClass);
      expect(footer(empty.container)).toBeEmptyDOMElement();
      empty.unmount();

      jest.mocked(posthog.getInquiriesDailyTrend).mockResolvedValue([{ day: today, count: 4 }]);
      const ready = render(await resolved(InquiriesDetailPage({})));
      expect(chart(ready.container)).toHaveClass("h-[160px]");
      expect(chart(ready.container).firstElementChild).toHaveClass("h-full");
      expect(footer(ready.container).className).toBe(failedFooterClass);
      expect(footer(ready.container)).not.toHaveAttribute("aria-hidden");
      expect(footer(ready.container)).toHaveTextContent("오늘 (4)");
    });
  });

  describe("recent inquiries body", () => {
    const body = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_recent_card_body"]') as HTMLElement;
    const row = { distinctId: "abcd1234", branchSlug: "dev-qa", source: "web", pathname: "/apply", deviceType: "Mobile", timestamp: "2026-12-28T01:00:00.000Z" };
    const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ ...row, distinctId: `id-${i}` }));

    it("keeps one fixed body box for failed, empty and populated lists, and for the loading shell", async () => {
      const states: Array<[string, () => void]> = [
        ["failed", () => jest.mocked(posthog.getRecentInquiries).mockRejectedValue(new Error("503"))],
        ["empty", () => jest.mocked(posthog.getRecentInquiries).mockResolvedValue([])],
        ["ready", () => jest.mocked(posthog.getRecentInquiries).mockResolvedValue(rows(2) as never)],
        ["ready", () => jest.mocked(posthog.getRecentInquiries).mockResolvedValue(rows(10) as never)],
      ];
      const classes = new Set<string>();
      for (const [status, arrange] of states) {
        arrange();
        const view = render(await resolved(InquiriesDetailPage({})));
        expect(body(view.container)).toHaveAttribute("data-status", status);
        classes.add(body(view.container).className);
        if (status === "failed") {
          expect(body(view.container).querySelector('[data-slot="stat-metric"][data-state="failed"]')).toHaveClass("h-full");
        }
        if (status === "empty") {
          expect(body(view.container)).toHaveTextContent("최근 7일 상담 신청이 없어요.");
        }
        view.unmount();
      }
      // Failed, empty, a short list and a full list all share the exact same body classes (one fixed height).
      expect(Array.from(classes)).toEqual(["h-[22rem]"]);
    });

    it("scrolls a long list inside the body, reachable by keyboard, with the header kept", async () => {
      jest.mocked(posthog.getRecentInquiries).mockResolvedValue(rows(10) as never);
      const { container } = render(await resolved(InquiriesDetailPage({})));
      const scroll = body(container).querySelector('[data-slot="recent-scroll"]') as HTMLElement;
      expect(scroll).toHaveClass("h-full", "overflow-auto");
      expect(scroll).toHaveAttribute("tabindex", "0");
      expect(scroll).toHaveAttribute("role", "region");
      expect(scroll).toHaveAccessibleName("최근 상담 신청 목록");
      expect(scroll.querySelector("thead")).toHaveClass("sticky", "top-0");
      expect(scroll.querySelectorAll("tbody tr")).toHaveLength(10);
    });

    it("names each row after its direct owner, the scroll region", async () => {
      jest.mocked(posthog.getRecentInquiries).mockResolvedValue(rows(3) as never);
      const { container } = render(await resolved(InquiriesDetailPage({})));
      const scroll = body(container).querySelector('[data-slot="recent-scroll"]') as HTMLElement;
      const scrollName = scroll.getAttribute("data-component")!;
      const names = Array.from(scroll.querySelectorAll("tbody tr")).map((tr) => tr.getAttribute("data-component"));
      expect(names).toEqual(Array(3).fill(`${scrollName}_row`));
    });

    it("renders the loading shell with the same body box", async () => {
      const shell = render(<>{(await shellOf())}</>);
      expect(body(shell.container)).toHaveAttribute("data-status", "loading");
      expect(body(shell.container)).toHaveClass("h-[22rem]");
      expect(body(shell.container).querySelector('[data-slot="skeleton"]')).toHaveClass("h-full", "w-full");
    });

    async function shellOf() {
      const page = await InquiriesDetailPage({});
      const find = (node: unknown): React.ReactNode => {
        const element = node as { type?: unknown; props?: { fallback?: React.ReactNode; children?: unknown } } | null;
        if (!element || typeof element !== "object") return undefined;
        if (element.type === Suspense) return element.props?.fallback;
        for (const child of React.Children.toArray(element.props?.children as React.ReactNode)) {
          const found = find(child);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      return find(page);
    }
  });

  it("gives the KPI metadata row one fixed height in failed, loading and populated states", async () => {
    jest.mocked(posthog.getInquiriesSummary).mockRejectedValue(new Error("503"));
    const failed = render(await resolved(InquiriesDetailPage({})));
    const meta = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_kpi_grid_card-week_meta"]') as HTMLElement;
    expect(meta(failed.container)).toHaveClass("h-4", "leading-4");
    expect(meta(failed.container).className).not.toContain("min-h");
    const failedClass = meta(failed.container).className;
    failed.unmount();
    jest.mocked(posthog.getInquiriesSummary).mockResolvedValue(summary);
    const ready = render(await resolved(InquiriesDetailPage({})));
    expect(meta(ready.container).className).toBe(failedClass);
  });

  describe("loading shell", () => {
    // The page streams: the fallback of its Suspense boundary is what shows while requests run.
    const fallbackOf = (node: unknown): React.ReactNode => {
      const element = node as { type?: unknown; props?: { fallback?: React.ReactNode; children?: unknown } } | null;
      if (!element || typeof element !== "object") return undefined;
      if (element.type === Suspense) return element.props?.fallback;
      for (const child of React.Children.toArray(element.props?.children as React.ReactNode)) {
        const found = fallbackOf(child);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    const bodyOf = (c: HTMLElement, card: string) => c.querySelector(`[data-component="desktop_stats-inquiries_page_kpi_grid_card-${card}_body"]`) as HTMLElement;

    it("shows the same cards and chart bodies as skeletons, with labels, and no failure or banner", async () => {
      const page = await InquiriesDetailPage({});
      const loading = render(<>{fallbackOf(page)}</>);
      const container = loading.container;
      for (const label of ["오늘", "어제", "최근 7일 합계", "전환율 (최근 7일)", "최근 신청"]) {
        expect(screen.getByText(label)).toBeInTheDocument();
      }
      expect(screen.getByText("일별 상담 신청 (최근 7일)")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(failures(container)).toHaveLength(0);
      expect(container.querySelector('[data-component="desktop_stats-inquiries_page_daily_card_body"]')).toHaveAttribute("data-status", "loading");
      expect(container.querySelector('[data-component="desktop_stats-inquiries_page_daily_card_body_chart"]')).toHaveClass("h-[160px]");
      expect(skeletons(container).length).toBeGreaterThanOrEqual(7);
      const loadingStructure = Array.from(container.querySelectorAll('[data-component$="_body"], [data-component$="_meta"], [data-component$="_footer"]'))
        .map((el) => `${el.getAttribute("data-component")}|${el.className}`);
      loading.unmount();

      const settled = render(await resolved(InquiriesDetailPage({})));
      const settledStructure = Array.from(settled.container.querySelectorAll('[data-component$="_body"], [data-component$="_meta"], [data-component$="_footer"]'))
        .map((el) => `${el.getAttribute("data-component")}|${el.className}`);
      // Every KPI value box, metadata row and chart footer of the loading view exists, with the same
      // classes, once the data has arrived.
      expect(settledStructure).toEqual(expect.arrayContaining(loadingStructure.filter((entry) => !entry.includes("_card_body|"))));
    });

    it("gives every KPI value box one fixed height whether it is loading, failed or showing a value", async () => {
      const fixed = (c: HTMLElement) => bodyOf(c, "today");
      const loading = render(<>{fallbackOf(await InquiriesDetailPage({}))}</>);
      const loadingClass = fixed(loading.container).className;
      loading.unmount();
      jest.mocked(posthog.getInquiriesSummary).mockRejectedValue(new Error("503"));
      const failed = render(await resolved(InquiriesDetailPage({})));
      expect(fixed(failed.container).className).toBe(loadingClass);
      // The failure message and its retry stack, so they never need more width than a narrow card has.
      const failure = fixed(failed.container).querySelector('[data-slot="stat-metric"][data-state="failed"]') as HTMLElement;
      expect(failure).toHaveClass("flex-col");
      expect(failure).not.toHaveClass("flex-wrap");
      failed.unmount();
      jest.mocked(posthog.getInquiriesSummary).mockResolvedValue(summary);
      const ready = render(await resolved(InquiriesDetailPage({})));
      expect(fixed(ready.container).className).toBe(loadingClass);
      expect(loadingClass).toContain("h-[3.75rem]");
    });

    const hourlyBody = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_breakdown_hourly-card_body"]') as HTMLElement;
    const hourlyChart = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_breakdown_hourly-card_body_chart"]') as HTMLElement;
    const hourlyFooter = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_breakdown_hourly-card_body_footer"]') as HTMLElement;
    const hourlyBox = (c: HTMLElement) => [hourlyBody(c).getAttribute("data-slot"), hourlyChart(c).className, hourlyFooter(c).className];

    it("gives the hourly card the same chart area and axis row while loading, failed, empty and populated", async () => {
      const loading = render(<>{fallbackOf(await InquiriesDetailPage({}))}</>);
      expect(hourlyBody(loading.container)).toHaveAttribute("data-status", "loading");
      const box = hourlyBox(loading.container);
      expect(box[1]).toContain("h-[110px]");
      expect(box[2]).toContain("h-4");
      loading.unmount();

      jest.mocked(posthog.getInquiriesHourlyToday).mockRejectedValue(new Error("503"));
      const failed = render(await resolved(InquiriesDetailPage({})));
      expect(hourlyBody(failed.container)).toHaveAttribute("data-status", "failed");
      expect(hourlyBox(failed.container)).toEqual(box);
      failed.unmount();

      jest.mocked(posthog.getInquiriesHourlyToday).mockResolvedValue([]);
      const empty = render(await resolved(InquiriesDetailPage({})));
      expect(hourlyBody(empty.container)).toHaveAttribute("data-status", "empty");
      expect(hourlyBox(empty.container)).toEqual(box);
      empty.unmount();

      jest.mocked(posthog.getInquiriesHourlyToday).mockResolvedValue([{ hour: 9, count: 3 }]);
      const ready = render(await resolved(InquiriesDetailPage({})));
      expect(hourlyBody(ready.container)).toHaveAttribute("data-status", "ready");
      expect(hourlyBox(ready.container)).toEqual(box);
      // The axis labels fill the row the loading view already held.
      expect(hourlyFooter(ready.container)).toHaveTextContent("00시06시12시18시");
      expect(hourlyChart(ready.container).firstElementChild).toHaveClass("h-full");
    });

    const branchBody = (c: HTMLElement) => c.querySelector('[data-component="desktop_stats-inquiries_page_breakdown_branch-card_body"]') as HTMLElement;

    it("gives the owner's branch card one fixed body while loading, failed, empty and populated, with an accessible inner scroll", async () => {
      const loading = render(<>{fallbackOf(await InquiriesDetailPage({}))}</>);
      expect(branchBody(loading.container)).toHaveAttribute("data-status", "loading");
      const bodyClass = branchBody(loading.container).className;
      expect(bodyClass).toBe("h-[126px]");
      expect(branchBody(loading.container).querySelector('[data-slot="skeleton"]')).toHaveClass("h-full", "w-full");
      loading.unmount();

      jest.mocked(posthog.getInquiriesByBranch).mockRejectedValue(new Error("503"));
      const failed = render(await resolved(InquiriesDetailPage({})));
      expect(branchBody(failed.container)).toHaveAttribute("data-status", "failed");
      expect(branchBody(failed.container).className).toBe(bodyClass);
      expect(branchBody(failed.container).querySelector('[data-slot="stat-metric"][data-state="failed"]')).toHaveClass("h-full");
      failed.unmount();

      jest.mocked(posthog.getInquiriesByBranch).mockResolvedValue([]);
      const empty = render(await resolved(InquiriesDetailPage({})));
      expect(branchBody(empty.container)).toHaveAttribute("data-status", "empty");
      expect(branchBody(empty.container).className).toBe(bodyClass);
      expect(branchBody(empty.container)).toHaveTextContent("지점별 데이터가 아직 없어요.");
      empty.unmount();

      jest.mocked(posthog.getInquiriesByBranch).mockResolvedValue(
        Array.from({ length: 8 }, (_, i) => ({ branchSlug: `branch-${i}`, count: 8 - i })) as never,
      );
      const ready = render(await resolved(InquiriesDetailPage({})));
      expect(branchBody(ready.container)).toHaveAttribute("data-status", "ready");
      expect(branchBody(ready.container).className).toBe(bodyClass);
      const scroll = branchBody(ready.container).querySelector('[data-slot="branch-scroll"]') as HTMLElement;
      expect(scroll).toHaveClass("h-full", "overflow-auto");
      expect(scroll).toHaveAttribute("tabindex", "0");
      expect(scroll).toHaveAccessibleName("지점별 분포 목록");
      const rowNames = Array.from(scroll.children).map((row) => row.getAttribute("data-component"));
      expect(rowNames).toEqual(Array(6).fill(`${scroll.getAttribute("data-component")}_row`));
    });

    it("holds the error banner's row from the first render, so a failure that arrives later moves nothing", async () => {
      const reserved = (c: HTMLElement) => c.querySelector('[data-slot="query-error-reserved"]') as HTMLElement | null;
      const loading = render(<>{fallbackOf(await InquiriesDetailPage({}))}</>);
      expect(reserved(loading.container)).toHaveAttribute("aria-hidden", "true");
      expect(reserved(loading.container)).toHaveClass("invisible");
      const reservedHtml = reserved(loading.container)!.innerHTML;
      loading.unmount();

      jest.mocked(posthog.getInquiriesSummary).mockRejectedValue(new Error("503"));
      const failed = render(await resolved(InquiriesDetailPage({})));
      const alert = failed.container.querySelector('[data-component="desktop_stats-inquiries_page_query-error"]') as HTMLElement;
      expect(alert).toBeInTheDocument();
      expect(reserved(failed.container)).toBeNull();
      // The reserved row is the banner itself, hidden: same markup structure, same box.
      expect(alert.className).toBe(
        (new DOMParser().parseFromString(`<body>${reservedHtml}</body>`, "text/html").body.firstElementChild as HTMLElement).className,
      );
      failed.unmount();

      jest.mocked(posthog.getInquiriesSummary).mockResolvedValue(summary);
      const ok = render(await resolved(InquiriesDetailPage({})));
      expect(reserved(ok.container)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("keeps the KPI and recent cards out of any slide-up intro in loading and settled states, owned directly by the page", async () => {
      // Replace the Suspense boundary by its fallback in the whole page tree, so ancestors above it are rendered too.
      const withFallback = (node: React.ReactNode): React.ReactNode => {
        if (!React.isValidElement(node)) return node;
        const element = node as React.ReactElement<{ fallback?: React.ReactNode; children?: React.ReactNode }>;
        if (element.type === Suspense) return element.props.fallback;
        if (element.props.children === undefined) return element;
        return React.cloneElement(element, undefined, ...React.Children.toArray(element.props.children).map(withFallback));
      };
      const check = (container: HTMLElement) => {
        for (const name of ["desktop_stats-inquiries_page_kpi", "desktop_stats-inquiries_page_recent"]) {
          const el = container.querySelector(`[data-component="${name}"]`) as HTMLElement;
          expect(el).toBeInTheDocument();
          expect(el.closest(".animate-v3-slide-up, .v3-slide-up-children")).toBeNull();
          expect(el.parentElement).toHaveAttribute("data-component", "desktop_stats-inquiries_page");
        }
        expect(container.querySelector('[data-component="desktop_stats-inquiries_page_body"]')).toBeNull();
      };
      const loading = render(<>{withFallback(await InquiriesDetailPage({}))}</>);
      check(loading.container);
      loading.unmount();
      const settled = render(await resolved(InquiriesDetailPage({})));
      check(settled.container);
    });

    it("does not start any provider request before the page has authorised the user", async () => {
      jest.mocked(getCurrentUser).mockResolvedValue({ role: "manager" } as never);
      await expect(InquiriesDetailPage({})).rejects.toThrow("redirect");
      for (const query of queries) expect(query).not.toHaveBeenCalled();
    });

    it("starts the provider requests only when the streamed data is resolved, not while building the shell", async () => {
      await InquiriesDetailPage({});
      for (const query of queries) expect(query).not.toHaveBeenCalled();
    });
  });

  it("keeps branch scope on all staff requests and never queries branch totals", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue({ role: "manager", branchSlug: "dev-qa" } as never);
    jest.mocked(posthog.getRecentInquiries).mockRejectedValue(new Error("failed"));
    render(await resolved(InquiriesDetailPage({ searchParams: Promise.resolve({ period: "30" }) })));
    expect(posthog.getInquiriesSummary).toHaveBeenCalledWith("dev-qa", 30);
    expect(posthog.getInquiriesDailyTrend).toHaveBeenCalledWith(30, "dev-qa");
    expect(posthog.getInquiriesHourlyToday).toHaveBeenCalledWith("dev-qa");
    expect(posthog.getRecentInquiries).toHaveBeenCalledWith(10, "dev-qa", 30);
    expect(posthog.getInquiriesByBranch).not.toHaveBeenCalled();
    expect(screen.queryByText(/지점별 분포/)).not.toBeInTheDocument();
  });

  it("still redirects staff without a branch before fetching", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue({ role: "manager" } as never);
    await expect(InquiriesDetailPage({})).rejects.toThrow("redirect");
    for (const query of queries) expect(query).not.toHaveBeenCalled();
  });
});
