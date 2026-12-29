import { render, screen } from "@testing-library/react";

import { getCurrentUser } from "@/lib/auth/cookies";
import * as posthog from "@/lib/observability/posthog";
import { getSummary } from "@/lib/observability/sentry";
import StatsPage from "./page";
import TrafficDetailPage from "./traffic/page";
import FunnelDetailPage from "./funnel/page";
import InquiriesDetailPage from "./inquiries/page";
import { resolveServerTree } from "@/features/stats/resolve-server-tree";

const resolved = async (page: Promise<React.ReactNode>) => resolveServerTree(await page);

jest.mock("next/navigation", () => ({
  redirect: jest.fn(() => { throw new Error("redirect"); }),
  useRouter: () => ({ refresh: jest.fn() }),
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
  formatRelativeKo: () => "방금 전", isPostHogConfigured: () => false,
}));
jest.mock("@/lib/observability/sentry", () => ({
  getSummary: jest.fn(), isSentryConfigured: () => false,
  formatSentryRelativeTime: () => "방금 전",
}));

it.each([
  ["overview", StatsPage], ["traffic", TrafficDetailPage], ["funnel", FunnelDetailPage],
  ["inquiries", InquiriesDetailPage],
] as const)("shows unavailable fallbacks without queries, skeletons or retries on %s", async (_route, Page) => {
  jest.clearAllMocks();
  jest.mocked(getCurrentUser).mockResolvedValue({ role: "owner" } as never);
  jest.mocked(getSummary).mockResolvedValue({} as never);

  const { container } = render(await resolved(Page({})));

  expect(screen.getByText(/연결이 설정되지 않아/)).toBeInTheDocument();
  expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  expect(screen.getAllByText("PostHog 연결이 필요해요.").length).toBeGreaterThan(0);
  if (_route === "traffic") {
    expect(container.querySelector('[data-component="desktop_stats-traffic_page_device-unavailable"]')).toHaveTextContent("PostHog 연결이 필요해요.");
    expect(screen.queryByText(/Mobile/)).not.toBeInTheDocument();
  }
  expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  // The only error text allowed is the hidden, inert placeholder that holds the banner's row.
  for (const el of screen.queryAllByText("통계를 불러오지 못했습니다")) {
    expect(el.closest('[data-slot="query-error-reserved"]')).toHaveAttribute("aria-hidden", "true");
  }
  expect(screen.queryByRole("button", { name: /다시 시도/ })).not.toBeInTheDocument();
  for (const [name, query] of Object.entries(posthog)) {
    if (name.startsWith("get")) expect(query).not.toHaveBeenCalled();
  }
});
