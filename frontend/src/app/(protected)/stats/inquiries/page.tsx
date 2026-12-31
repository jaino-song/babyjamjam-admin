import { Suspense } from "react";
import { redirect } from "next/navigation";

import { Block } from "@/components/app/v3/Block";
import { StatsPeriodNotice, StatsPeriodProvider } from "@/components/app/stats/StatsPeriodSelector";
import { InquiriesStatsData } from "@/features/stats/InquiriesStatsData";
import { InquiriesStatsView } from "@/features/stats/InquiriesStatsView";
import { getCurrentUser } from "@/lib/auth/cookies";
import { ROLES } from "@/lib/constants/roles";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { isPostHogConfigured } from "@/lib/observability/posthog";
import { parseStatsPeriodParam } from "@/lib/observability/stats-period";
import { StatsHero } from "../_components/StatsHero";

export const metadata = { title: "상담 신청 · 통계" };
export const revalidate = 60;

interface InquiriesDetailPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function InquiriesDetailPage({ searchParams }: InquiriesDetailPageProps) {
  const user = await getCurrentUser();
  const isOwner = user?.role === ROLES.owner;
  const branchSlug = isOwner ? null : user?.branchSlug ?? null;

  // Fail-closed: a non-owner without a usable branchSlug would otherwise
  // run PostHog queries with an empty branch filter and see cross-branch
  // inquiries. Block before any fetch.
  if (!isOwner && !branchSlug) {
    redirect("/dashboard");
  }

  const params = searchParams ? await searchParams : {};
  const period = parseStatsPeriodParam(params.period);
  if (period === null) {
    return <StatsPeriodNotice title="상담 통계 기간을 확인해 주세요" dataComponent="desktop_stats-inquiries_page_period-error" />;
  }
  const posthogConfigured = isPostHogConfigured();
  const today = new Date();

  // Authorisation and the period are settled above; only the provider requests stream. The loading view
  // is the same structure as the settled one, so the cards and chart bodies keep their boxes.
  return (
    <StatsPeriodProvider key={period} initialPeriod={period}>
    <section data-component="desktop_stats-inquiries_page" className="flex flex-col gap-6 pb-10">
      <Block name="desktop_stats-inquiries_page_hero" className="shrink-0">
        <StatsHero
          title={isOwner ? "상담 신청 통계" : `${user?.branchName ?? "내 지점"} 상담 신청 통계`}
          subtitle={
            isOwner
              ? "PostHog · 일별/시간대별/지점별/소스별 분석"
              : "PostHog · 일별/시간대별/소스별 분석"
          }
          rightValue={formatDateForDisplay(today)}
          backHref={isOwner ? `/stats?period=${period}` : undefined}
          backLabel={isOwner ? "통계 overview로" : undefined}
          dataComponent="desktop_stats-inquiries_page_hero_content"
        />
      </Block>

      {/* No positional intro here: the cards inside the boundary are replaced when the requests finish, so a
          translate on them (or on a wrapper) would move their viewport position between pending and settled. */}
      <Suspense
        fallback={
          <InquiriesStatsView period={period} isOwner={isOwner} posthogConfigured={posthogConfigured} results={null} />
        }
      >
        <InquiriesStatsData
          period={period}
          isOwner={isOwner}
          branchSlug={branchSlug}
          posthogConfigured={posthogConfigured}
        />
      </Suspense>
    </section>
    </StatsPeriodProvider>
  );
}
