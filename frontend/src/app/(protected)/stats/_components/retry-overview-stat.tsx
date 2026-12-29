"use server";

import { loadPostHogStat } from "@/features/stats/load-posthog-stat";
import { getCurrentUser } from "@/lib/auth/cookies";
import { ROLES } from "@/lib/constants/roles";
import {
  getDeviceBreakdown,
  getFunnelSummary,
  getInquiriesDailyTrend,
  getInquiriesSummary,
  getTopPages,
  getTrafficSummary,
  isPostHogConfigured,
} from "@/lib/observability/posthog";
import { parseStatsPeriodParam } from "@/lib/observability/stats-period";
import {
  devicesSlots,
  funnelSlots,
  inquiriesSlots,
  topPagesSlots,
  trafficSlots,
  trendSlots,
  type OverviewSlots,
} from "./overview-slots";

/**
 * Re-fetches exactly one failed overview request. Requests that already succeeded are not touched,
 * and a request that fails again returns null so its metric stays a final 조회 실패.
 */
export async function retryOverviewStat(period: number, request: string): Promise<OverviewSlots | null> {
  // The action is reachable directly, so it re-checks the same owner-only access as the page.
  const user = await getCurrentUser();
  if (user?.role !== ROLES.owner) return null;
  const days = parseStatsPeriodParam(String(period));
  if (days === null || !isPostHogConfigured()) return null;

  switch (request) {
    case "inquiries": {
      const data = await loadPostHogStat(getInquiriesSummary(undefined, days));
      return data && inquiriesSlots(data, days);
    }
    case "trend": {
      const data = await loadPostHogStat(getInquiriesDailyTrend(days));
      return data && trendSlots(data, days);
    }
    case "funnel": {
      const data = await loadPostHogStat(getFunnelSummary(days));
      return data && funnelSlots(data);
    }
    case "traffic": {
      const data = await loadPostHogStat(getTrafficSummary(days));
      return data && trafficSlots(data);
    }
    case "topPages": {
      const data = await loadPostHogStat(getTopPages(days, 4));
      return data && topPagesSlots(data);
    }
    case "devices": {
      const data = await loadPostHogStat(getDeviceBreakdown(days));
      return data && devicesSlots(data);
    }
    default:
      return null;
  }
}
