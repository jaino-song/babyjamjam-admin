import { loadPostHogStat } from "@/features/stats/load-posthog-stat";
import {
  getInquiriesByBranch,
  getInquiriesDailyTrend,
  getInquiriesHourlyToday,
  getInquiriesSummary,
  getRecentInquiries,
} from "@/lib/observability/posthog";
import type { StatsPeriod } from "@/lib/observability/stats-period";
import { InquiriesStatsView } from "./InquiriesStatsView";

interface InquiriesStatsDataProps {
  period: StatsPeriod;
  isOwner: boolean;
  /** Already authorised by the page: `null` only for an owner. */
  branchSlug: string | null;
  posthogConfigured: boolean;
}

/** Runs the inquiry requests, then renders the settled view in place of the page's loading view. */
export async function InquiriesStatsData({ period, isOwner, branchSlug, posthogConfigured }: InquiriesStatsDataProps) {
  const [summary, daily, hourly, recent] = await Promise.all([
    posthogConfigured ? loadPostHogStat(getInquiriesSummary(branchSlug, period)) : null,
    posthogConfigured ? loadPostHogStat(getInquiriesDailyTrend(period, branchSlug)) : null,
    posthogConfigured ? loadPostHogStat(getInquiriesHourlyToday(branchSlug)) : null,
    posthogConfigured ? loadPostHogStat(getRecentInquiries(10, branchSlug, period)) : null,
  ]);
  const byBranch = posthogConfigured && isOwner ? await loadPostHogStat(getInquiriesByBranch(period)) : [];

  return (
    <InquiriesStatsView
      period={period}
      isOwner={isOwner}
      posthogConfigured={posthogConfigured}
      results={{ summary, daily, hourly, recent, byBranch }}
    />
  );
}
