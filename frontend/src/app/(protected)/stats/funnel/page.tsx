import { redirect } from "next/navigation";

import { Block } from "@/components/app/v3/Block";
import {
  StatsPeriodNotice,
  StatsPeriodProvider,
  StatsPeriodSelector,
  StatsSourceEmpty,
  StatsSourceNotice,
} from "@/components/app/stats/StatsPeriodSelector";
import { Skeleton } from "@/components/ui/skeleton";
import { StatsQueryError } from "@/features/stats/StatsQueryError";
import { loadPostHogStat } from "@/features/stats/load-posthog-stat";
import { getCurrentUser } from "@/lib/auth/cookies";
import { ROLES } from "@/lib/constants/roles";
import {
  getEntryPages,
  getExitPages,
  getFunnelSummary,
  getPageNavSummary,
  getPagesDetail,
  getPageTransitions,
  isPostHogConfigured,
} from "@/lib/observability/posthog";
import {
  parseStatsPeriodParam,
  statsPeriodLabel,
} from "@/lib/observability/stats-period";
import { StatsHero } from "../_components/StatsHero";
import { KpiCard } from "../_components/KpiCard";
import { FunnelBars } from "../_components/FunnelBars";
import { InfoTooltip } from "../_components/InfoTooltip";

export const metadata = { title: "페이지 이동 통계 · 통계" };
export const revalidate = 60;

interface FunnelDetailPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function FunnelDetailPage({ searchParams }: FunnelDetailPageProps) {
  const user = await getCurrentUser();
  if (user?.role !== ROLES.owner) {
    redirect("/stats/inquiries");
  }

  const params = searchParams ? await searchParams : {};
  const period = parseStatsPeriodParam(params.period);
  if (period === null) {
    return <StatsPeriodNotice title="페이지 이동 통계 기간을 확인해 주세요" dataComponent="desktop_stats-funnel_page_period-error" />;
  }
  const posthogConfigured = isPostHogConfigured();

  const [
    navSummary,
    pages,
    entryPages,
    exitPages,
    transitions,
    conversionFunnel,
  ] = await Promise.all([
    posthogConfigured ? loadPostHogStat(getPageNavSummary(period)) : null,
    posthogConfigured ? loadPostHogStat(getPagesDetail(period, 20)) : null,
    posthogConfigured ? loadPostHogStat(getEntryPages(period, 8)) : null,
    posthogConfigured ? loadPostHogStat(getExitPages(period, 8)) : null,
    posthogConfigured ? loadPostHogStat(getPageTransitions(period, 12)) : null,
    posthogConfigured ? loadPostHogStat(getFunnelSummary(period)) : null,
  ]);

  const hasPostHogError = posthogConfigured && [navSummary, pages, entryPages, exitPages, transitions, conversionFunnel].some((value) => value === null);

  const maxPv = Math.max(1, ...(pages ?? []).map((p) => p.pv));
  const maxEntry = Math.max(1, ...(entryPages ?? []).map((p) => p.count));
  const maxExit = Math.max(1, ...(exitPages ?? []).map((p) => p.count));
  const maxTransition = Math.max(1, ...(transitions ?? []).map((t) => t.count));

  return (
    <StatsPeriodProvider key={period} initialPeriod={period}>
    <section data-component="desktop_stats-funnel_page" className="flex flex-col gap-6 pb-10">
      <Block name="desktop_stats-funnel_page_hero" className="shrink-0">
        <StatsHero
          title="페이지 이동 통계"
          subtitle="PostHog · 각 페이지의 트래픽 + 페이지 간 이동 경로"
          rightLabel="기간"
          rightValue={statsPeriodLabel(period)}
          backHref={`/stats?period=${period}`}
          backLabel="통계 overview로"
          dataComponent="desktop_stats-funnel_page_hero_content"
        />
      </Block>

      {hasPostHogError && <StatsQueryError dataComponent="desktop_stats-funnel_page_query-error" />}

      <StatsPeriodSelector
        basePath="/stats/funnel"
        period={period}
        dataComponent="desktop_stats-funnel_page_period-selector"
      />

      {!posthogConfigured && (
        <StatsSourceNotice
          sources={["PostHog"]}
          dataComponent="desktop_stats-funnel_page_source-unavailable"
        />
      )}

      <Block name="desktop_stats-funnel_page_kpi" className="shrink-0">
        <div
          data-component="desktop_stats-funnel_page_kpi_grid"
          className="grid grid-cols-2 lg:grid-cols-4 gap-3"
        >
          <KpiCard
            isLoading={posthogConfigured && navSummary === null}
            iconEmoji="📄"
            label="활성 페이지"
            value={posthogConfigured && navSummary ? navSummary.activePages : "—"}
            unit={posthogConfigured && navSummary ? "개" : undefined}
            dataComponent="desktop_stats-funnel_page_kpi_grid_card-pages"
            infoText={
                `${statsPeriodLabel(period)} 동안 조회수가 1회 이상 기록된 페이지 수.`
            }
          />
          <KpiCard
            isLoading={posthogConfigured && navSummary === null}
            iconEmoji="👁"
            label={`총 조회수 (${statsPeriodLabel(period)})`}
            value={posthogConfigured && navSummary ? navSummary.totalPv.toLocaleString("ko-KR") : "—"}
            dataComponent="desktop_stats-funnel_page_kpi_grid_card-pv"
            infoText={
                `${statsPeriodLabel(period)}간 발생한 전체 페이지 조회 횟수.\n같은 사용자의 반복 방문도 모두 포함.`
            }
          />
          <KpiCard
            isLoading={posthogConfigured && navSummary === null}
            iconEmoji="∅"
            label="평균 조회수/페이지"
            value={posthogConfigured && navSummary ? navSummary.avgPvPerPage.toFixed(1) : "—"}
            dataComponent="desktop_stats-funnel_page_kpi_grid_card-avg"
            infoText={
              "총 조회수 ÷ 활성 페이지 수.\n페이지당 평균 방문 빈도를 나타냅니다."
            }
          />
          <KpiCard
            isLoading={posthogConfigured && navSummary === null}
            iconEmoji="↩"
            label="평균 이탈률"
            value={posthogConfigured && navSummary ? navSummary.avgBouncePct.toFixed(1) : "—"}
            unit={posthogConfigured && navSummary ? "%" : undefined}
            tone={posthogConfigured && navSummary && navSummary.avgBouncePct > 60 ? "warn" : "default"}
            dataComponent="desktop_stats-funnel_page_kpi_grid_card-bounce"
            infoText={
              "한 방문에서 한 페이지만 보고 떠난 비율.\n다른 페이지로 이동하지 않고 나간 사용자의 비중을 나타냅니다."
            }
          />
        </div>
      </Block>

      {/* Main: per-page detail table */}
      <Block name="desktop_stats-funnel_page_pages">
        <div
          data-component="desktop_stats-funnel_page_pages_card"
          className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6 overflow-hidden"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
            <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">페이지별 상세 ({statsPeriodLabel(period)})</h3>
            <InfoTooltip
              text={
                "각 페이지의 조회수, 방문자, 시작 페이지로 쓰인 횟수, 종료 페이지로 쓰인 횟수, 그 페이지에서 시작한 세션 중 한 페이지만 보고 나간 비율(이탈률)을 보여줍니다."
              }
              dataComponent="desktop_stats-funnel_page_pages_card_head_info"
            />
            <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
            <div className="ml-auto text-[calc(0.7rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              {!posthogConfigured ? "—" : pages === null ? (
                <Skeleton data-component="desktop_stats-funnel_page_pages_card_total_skeleton" className="h-4 w-20" />
              ) : `총 ${pages.length}개 페이지`}
            </div>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-funnel_page_pages-unavailable" />
          ) : pages === null ? (
            <Skeleton data-component="desktop_stats-funnel_page_pages_card_skeleton" className="h-32 w-full" />
          ) : pages.length === 0 ? (
            <p className="text-center py-8 text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              {statsPeriodLabel(period)} 트래픽이 없어요.
            </p>
          ) : (
            <table className="w-full text-[calc(0.82rem*var(--glint-ui-text-scale,1))]">
              <thead>
                <tr className="bg-v3-dim-white border-b border-v3-border">
                  <th className="text-left font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">경로</th>
                  <th className="text-right font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">조회수</th>
                  <th className="text-right font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">방문자</th>
                  <th className="text-right font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">시작</th>
                  <th className="text-right font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">종료</th>
                  <th className="text-right font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">이탈률</th>
                  <th className="font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">조회수 분포</th>
                </tr>
              </thead>
              <tbody>
                {pages.map((p, i) => (
                  <tr
                    key={`${p.path}-${i}`}
                    data-component="desktop_stats-funnel_page_pages_card_body_row"
                    className="border-b border-v3-border last:border-0 hover:bg-v3-dim-white"
                  >
                    <td className="px-3 py-3 font-mono text-v3-text">{p.path}</td>
                    <td className="px-3 py-3 text-right font-semibold tabular-nums">{p.pv}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{p.unique}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{p.entries}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{p.exits}</td>
                    <td
                      className={`px-3 py-3 text-right tabular-nums ${
                        p.bouncePct > 60 ? "text-red-600 font-semibold" : ""
                      }`}
                    >
                      {p.entries === 0 ? "—" : `${p.bouncePct.toFixed(0)}%`}
                    </td>
                    <td className="px-3 py-3">
                      <div className="h-2 rounded-full bg-v3-dim-white overflow-hidden min-w-[calc(80px*var(--glint-ui-scale,1))]">
                        <div
                          className="h-full bg-gradient-to-r from-v3-primary to-blue-700"
                          style={{ width: `${(p.pv / maxPv) * 100}%` }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Block>

      {/* Entry & Exit pages */}
      <Block
        name="desktop_stats-funnel_page_entry-exit"
        className="grid grid-cols-1 lg:grid-cols-2 gap-4"
      >
        <div
          data-component="desktop_stats-funnel_page_entry-exit_entry-card"
          className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
            <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">주요 시작 페이지</h3>
            <InfoTooltip
              text={
                "각 세션의 첫 페이지뷰(entry page) 통계.\n사용자가 사이트에 들어왔을 때 가장 자주 보는 페이지를 표시합니다."
              }
              dataComponent="desktop_stats-funnel_page_entry-exit_entry-card_head_info"
            />
            <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-funnel_page_entry-unavailable" />
          ) : entryPages === null ? (
            <Skeleton data-component="desktop_stats-funnel_page_entry-exit_entry-card_skeleton" className="h-32 w-full" />
          ) : entryPages.length === 0 ? (
            <p className="text-center py-6 text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              세션 데이터가 아직 없어요.
            </p>
          ) : (
            <div className="space-y-2.5">
              {entryPages.map((p) => (
                <div key={p.path} className="flex items-center gap-3">
                  <span className="w-[calc(130px*var(--glint-ui-scale,1))] truncate text-[calc(0.78rem*var(--glint-ui-text-scale,1))] font-mono text-v3-text">
                    {p.path}
                  </span>
                  <div className="flex-1 h-5 rounded-md bg-v3-dim-white overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-v3-primary to-blue-700"
                      style={{ width: `${(p.count / maxEntry) * 100}%` }}
                    />
                  </div>
                  <span className="w-20 text-right text-[calc(0.78rem*var(--glint-ui-text-scale,1))] font-semibold tabular-nums">
                    {p.count}
                    <span className="ml-1 text-[calc(0.65rem*var(--glint-ui-text-scale,1))] font-normal text-v3-text-muted">
                      {p.pct.toFixed(0)}%
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div
          data-component="desktop_stats-funnel_page_entry-exit_exit-card"
          className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
            <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">주요 종료 페이지</h3>
            <InfoTooltip
              text={
                "각 세션의 마지막 페이지뷰(exit page) 통계.\n사용자가 사이트를 떠나기 직전에 가장 자주 본 페이지를 표시합니다."
              }
              dataComponent="desktop_stats-funnel_page_entry-exit_exit-card_head_info"
            />
            <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-funnel_page_exit-unavailable" />
          ) : exitPages === null ? (
            <Skeleton data-component="desktop_stats-funnel_page_entry-exit_exit-card_skeleton" className="h-32 w-full" />
          ) : exitPages.length === 0 ? (
            <p className="text-center py-6 text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              세션 데이터가 아직 없어요.
            </p>
          ) : (
            <div className="space-y-2.5">
              {exitPages.map((p) => (
                <div key={p.path} className="flex items-center gap-3">
                  <span className="w-[calc(130px*var(--glint-ui-scale,1))] truncate text-[calc(0.78rem*var(--glint-ui-text-scale,1))] font-mono text-v3-text">
                    {p.path}
                  </span>
                  <div className="flex-1 h-5 rounded-md bg-v3-dim-white overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-red-500 to-red-600"
                      style={{ width: `${(p.count / maxExit) * 100}%` }}
                    />
                  </div>
                  <span className="w-20 text-right text-[calc(0.78rem*var(--glint-ui-text-scale,1))] font-semibold tabular-nums">
                    {p.count}
                    <span className="ml-1 text-[calc(0.65rem*var(--glint-ui-text-scale,1))] font-normal text-v3-text-muted">
                      {p.pct.toFixed(0)}%
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Block>

      {/* Page transitions */}
      <Block name="desktop_stats-funnel_page_transitions">
        <div
          data-component="desktop_stats-funnel_page_transitions_card"
          className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
            <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">주요 페이지 이동 경로</h3>
            <InfoTooltip
              text={
                "한 세션 안에서 사용자가 페이지 A를 본 직후 페이지 B로 이동한 횟수.\n가장 자주 발생한 이동 경로를 통해 자연스러운 네비게이션 흐름을 파악합니다."
              }
              dataComponent="desktop_stats-funnel_page_transitions_card_head_info"
            />
            <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
            <div className="ml-auto text-[calc(0.7rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              {!posthogConfigured ? "—" : transitions === null ? (
                <Skeleton data-component="desktop_stats-funnel_page_transitions_card_total_skeleton" className="h-4 w-20" />
              ) : `상위 ${transitions.length}개`}
            </div>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-funnel_page_transitions-unavailable" />
          ) : transitions === null ? (
            <Skeleton data-component="desktop_stats-funnel_page_transitions_card_skeleton" className="h-32 w-full" />
          ) : transitions.length === 0 ? (
            <p className="text-center py-8 text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              연속된 페이지뷰 데이터가 아직 없어요. (한 방문에서 페이지를 2개 이상 발생해야 표시됩니다)
            </p>
          ) : (
            <div className="space-y-2">
              {transitions.map((t, i) => (
                <div
                  key={`${t.fromPath}-${t.toPath}-${i}`}
                  data-component="desktop_stats-funnel_page_transitions_card_transition-row"
                  className="flex items-center gap-3 py-2.5 px-3 rounded-lg hover:bg-v3-dim-white"
                >
                  <span className="font-mono text-[calc(0.78rem*var(--glint-ui-text-scale,1))] text-v3-text shrink-0 max-w-[calc(180px*var(--glint-ui-scale,1))] truncate">
                    {t.fromPath}
                  </span>
                  <span className="text-v3-primary text-base shrink-0">→</span>
                  <span className="font-mono text-[calc(0.78rem*var(--glint-ui-text-scale,1))] text-v3-text shrink-0 max-w-[calc(180px*var(--glint-ui-scale,1))] truncate">
                    {t.toPath}
                  </span>
                  <div className="flex-1 h-2 rounded-full bg-v3-dim-white overflow-hidden mx-2 min-w-[calc(60px*var(--glint-ui-scale,1))]">
                    <div
                      className="h-full bg-gradient-to-r from-v3-primary to-blue-700"
                      style={{ width: `${(t.count / maxTransition) * 100}%` }}
                    />
                  </div>
                  <span className="text-[calc(0.78rem*var(--glint-ui-text-scale,1))] font-semibold tabular-nums shrink-0 w-16 text-right">
                    {t.count}회
                    <span className="ml-1 text-[calc(0.65rem*var(--glint-ui-text-scale,1))] font-normal text-v3-text-muted">
                      {t.pct.toFixed(0)}%
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Block>

      {/* Conversion funnel (kept as a featured "주요 전환 펀널") */}
      <Block name="desktop_stats-funnel_page_conversion">
        <div
          data-component="desktop_stats-funnel_page_conversion_card"
          className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-4">
            <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">
              핵심 전환 펀널 · 가격 → 상담
            </h3>
            <InfoTooltip
              text={
                `가격 페이지 진입부터 상담 신청 제출까지 5단계의 사용자 흐름 (${statsPeriodLabel(period)}).\n사이트의 핵심 비즈니스 전환 경로를 별도로 추적합니다.`
              }
              dataComponent="desktop_stats-funnel_page_conversion_card_head_info"
            />
            <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
            <div className="ml-auto text-[calc(0.7rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              {!posthogConfigured ? "—" : conversionFunnel === null ? (
                <Skeleton data-component="desktop_stats-funnel_page_conversion_card_rate_skeleton" className="h-4 w-20" />
              ) : (
                <>
                  전환율{" "}
                  <strong className="text-v3-text">
                    {conversionFunnel.conversionRate.toFixed(1)}%
                  </strong>
                </>
              )}
            </div>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-funnel_page_conversion-unavailable" />
          ) : conversionFunnel === null ? (
            <Skeleton data-component="desktop_stats-funnel_page_conversion_card_body_skeleton" className="h-32 w-full" />
          ) : (
            <FunnelBars
              dataComponent="desktop_stats-funnel_page_conversion_card_body_bars"
              steps={conversionFunnel.steps}
              biggestDropStep={conversionFunnel.biggestDropStep}
              variant="verbose"
            />
          )}
        </div>
      </Block>
    </section>
    </StatsPeriodProvider>
  );
}
