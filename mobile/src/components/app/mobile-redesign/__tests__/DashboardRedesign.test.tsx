import { fireEvent, render, screen, within } from "@testing-library/react";
import { User } from "lucide-react";

import { DashboardRedesign, type DashboardRedesignProps } from "../DashboardRedesign";

const props: DashboardRedesignProps = {
  analytics: [{ label: "서비스 진행 중", value: "0", icon: User, tone: "primary" }],
  sections: [],
  filters: [{ label: "전체", count: "0" }],
  loadMore: false,
};

describe("DashboardRedesign query states", () => {
  it.each([
    ["전체", "3영업일 내 시작·종료 예정인 고객이 없습니다."],
    ["시작 예정", "서비스 시작 예정 고객이 없습니다."],
    ["종료 예정", "서비스 종료 예정 고객이 없습니다."],
  ])("explains an empty %s filter", (activeFilter, message) => {
    render(<DashboardRedesign {...props} activeFilter={activeFilter} />);
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it("does not present client-query failure as an empty list or zero filter count", () => {
    const retry = jest.fn();
    render(<DashboardRedesign {...props} isError onRetry={retry} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("최근 현황을 불러오지 못했습니다.");
    expect(screen.queryByText("3영업일 내 시작·종료 예정인 고객이 없습니다.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /전체/ })).not.toHaveTextContent("0");
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("does not display guessed summary counts after an analytics failure", () => {
    const retry = jest.fn();
    render(<DashboardRedesign {...props} isAnalyticsError onRetryAnalytics={retry} />);
    expect(screen.queryByText("서비스 진행 중")).not.toBeInTheDocument();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("요약 정보를 불러오지 못했습니다.");
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByText("3영업일 내 시작·종료 예정인 고객이 없습니다.")).toBeInTheDocument();
  });

  it("keeps the failure visible and prevents repeat retry while fetching", () => {
    render(<DashboardRedesign {...props} isError isRetrying onRetry={jest.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("최근 현황을 불러오지 못했습니다.");
    expect(screen.getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
  });

  it("keeps loading distinct from an empty result", () => {
    const { container } = render(<DashboardRedesign {...props} loading />);
    expect(container.querySelector('[data-component="mobile_dashboard_page_content_list-card_body_loading-skeleton"]')).toBeInTheDocument();
    expect(screen.queryByText("3영업일 내 시작·종료 예정인 고객이 없습니다.")).not.toBeInTheDocument();
  });

  it("keeps the summary label, icon and card mounted from pending to loaded", () => {
    const { container, rerender } = render(<DashboardRedesign {...props} loading analyticsLoading />);
    const tile = container.querySelector('[data-slot="stat-mini"]');
    const content = tile?.querySelector('[data-slot="stat-mini-content"]');
    const icon = tile?.querySelector("svg");
    const label = screen.getByText("서비스 진행 중");
    expect(icon).toBeInTheDocument();
    const value = content?.querySelector('[data-slot="stat-mini-value"]');
    expect(value).toHaveAttribute("aria-busy", "true");
    expect(value?.querySelector('[data-slot="mini-stat-skeleton-num"]')).toBeInTheDocument();
    expect(value?.textContent).toBe("");

    rerender(<DashboardRedesign {...props} loading />);
    expect(tile?.querySelector('[data-slot="stat-mini-content"]')).toBe(content);
    expect(content?.querySelector('[data-slot="stat-mini-value"]')).toBe(value);
    expect(value).toHaveTextContent("0");
    expect(value).not.toHaveAttribute("aria-busy");
    expect(screen.queryByText("3영업일 내 시작·종료 예정인 고객이 없습니다.")).not.toBeInTheDocument();

    rerender(<DashboardRedesign {...props} />);
    expect(container.querySelector('[data-slot="stat-mini"]')).toBe(tile);
    expect(tile?.querySelector("svg")).toBe(icon);
    expect(screen.getByText("서비스 진행 중")).toBe(label);
    expect(tile?.querySelector('[data-slot="stat-mini-content"]')).toBe(content);
    expect(content?.querySelector('[data-slot="stat-mini-value"]')).toBe(value);
    expect(value).toHaveTextContent("0");
    expect(tile).not.toHaveClass("animate-v3-pop-up");
    expect(tile).not.toHaveClass("pop-up");
  });

  it("renders available activity without empty-state copy", () => {
    render(<DashboardRedesign {...props} sections={[{ title: "전체", rows: [{ name: "QA 고객", meta: "서비스 시작 예정", initial: "Q", badge: "대기", badgeTone: "muted", onClick: jest.fn() }] }]} />);
    expect(screen.getByText("QA 고객")).toBeInTheDocument();
    expect(screen.queryByText("3영업일 내 시작·종료 예정인 고객이 없습니다.")).not.toBeInTheDocument();
  });

  describe("failed refetch with earlier data on screen", () => {
    const rows = [{ title: "전체", rows: [{ name: "QA 고객", meta: "서비스 시작 예정", initial: "Q", badge: "대기", badgeTone: "muted" as const, onClick: jest.fn() }] }];

    it("keeps the cached rows and pill counts under one inline notice that retries", () => {
      const retry = jest.fn();
      render(<DashboardRedesign {...props} filters={[{ label: "전체", count: "3" }]} sections={rows} isStale onRetry={retry} />);
      expect(screen.getByText("QA 고객")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /전체/ })).toHaveTextContent("3");
      expect(screen.queryByText("최근 현황을 불러오지 못했습니다.")).not.toBeInTheDocument();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
      fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
      expect(retry).toHaveBeenCalledTimes(1);
    });

    it("disables the clients notice's retry while it is in flight", () => {
      render(<DashboardRedesign {...props} sections={rows} isStale isRetrying onRetry={jest.fn()} />);
      expect(within(screen.getByRole("alert")).getByRole("button", { name: /다시 시도/ })).toBeDisabled();
    });

    it("keeps the cached summary numbers under one inline notice that retries", () => {
      const retry = jest.fn();
      render(<DashboardRedesign {...props} isAnalyticsStale onRetryAnalytics={retry} />);
      expect(screen.getByText("서비스 진행 중")).toBeInTheDocument();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
      expect(screen.queryByText("요약 정보를 불러오지 못했습니다.")).not.toBeInTheDocument();
      fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
      expect(retry).toHaveBeenCalledTimes(1);
    });

    it("disables the summary notice's retry while it is in flight", () => {
      render(<DashboardRedesign {...props} isAnalyticsStale isRetryingAnalytics onRetryAnalytics={jest.fn()} />);
      expect(within(screen.getByRole("alert")).getByRole("button", { name: /다시 시도/ })).toBeDisabled();
    });

    it("shows no notice when nothing failed", () => {
      render(<DashboardRedesign {...props} sections={rows} />);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
});
