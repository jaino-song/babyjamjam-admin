"use client";

import { MESSAGE_RECORD_STATUS_FILTER_LABELS, MESSAGE_RECORD_ZONE_LABELS } from "@babyjamjam/shared";
import { ArrowLeft, FileText, MessageSquareText, Monitor, Send, UserPlus, Workflow } from "lucide-react";

import { MessageSectionNavPlaceholder } from "@/components/app/mobile-redesign/MessageSectionNav";
import { MessageHistoryRowSkeleton } from "@/components/app/mobile-redesign/MessageHistoryRowSkeleton";
import { InfoCard } from "@/components/app/mobile-redesign/detail-sheet";
import { MobileDetailSlideUp } from "@/components/app/mobile-redesign/mobile-detail-slideup";
import { FilterPills, ListCard, ListCountSkeleton, ListRowsSkeleton } from "@/components/app/mobile-redesign/primitives";
import { SettingsListCard, SettingsListItem, SettingsListRowsSkeleton, SettingsSwitchSkeleton } from "@/components/app/mobile-redesign/settings/SettingsListCard";
import { SlidingCard } from "@/components/app/mobile-redesign/sliding-card";
import { useUpcomingRowsHint } from "@/components/app/mobile-redesign/use-upcoming-rows-hint";
import { ContentPaper } from "@/components/app/root/content-paper";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";

import editorStyles from "./MessagePermissionPending.module.css";
import { MessageTemplateDetailPending } from "./MessageTemplateDetail";
import { MessageTemplatesPending } from "./MessageTemplatesList";

const BASE = "mobile_messages_permission-guard_loading";
const SCREEN_BASE = `${BASE}_screen`;
const CONTENT_BASE = `${SCREEN_BASE}_content`;
const SLIDING_BASE = `${CONTENT_BASE}_sliding-card`;
const LIST_BASE = `${SLIDING_BASE}_stage_list-pane_list`;

export function MessagePermissionPending({ pathname }: { pathname: string | null }) {
  const authUserQuery = useGetAuthUser();
  const { skeletonRows: upcomingSkeletonRows } = useUpcomingRowsHint();

  if (pathname === "/messages/templates" || pathname === "/messages/system-templates") {
    return <MessageTemplatesPending />;
  }

  if (pathname?.startsWith("/messages/templates/") && pathname.endsWith("/edit")) {
    return <MessageTemplateDetailPending />;
  }

  if (pathname === "/messages/templates/new") {
    const base = "mobile_messages_templates_new_page";
    const paperBase = `${base}_content_paper`;
    return (
      <div data-component={base} className={editorStyles.newTemplate} data-slot="new-template">
        <section data-component={`${base}_content`} className="mx-auto px-4 py-6 sm:px-6 sm:py-8 md:px-12">
          <div data-component={`${base}_content_nav`} className="mb-4">
            <Button data-component={`${base}_content_nav_back`} variant="ghost" size="icon" aria-label="템플릿 목록으로 돌아가기" disabled>
              <ArrowLeft aria-hidden="true" className="h-6 w-6" />
            </Button>
          </div>
          <ContentPaper
            data-component={paperBase}
            data-source-component="ContentPaper"
            title="템플릿 생성"
            subtitle="템플릿 생성은 데스크톱에서만 가능합니다"
            disableAnimation
          >
            <LoadingState data-component={`${paperBase}_permission-status`} label="메시지 발송 권한 확인 중" className="sr-only" />
            <div className={editorStyles.desktopOnly} data-slot="desktop-only" data-component={`${paperBase}_desktop-only`}>
              <div className={editorStyles.desktopIcon} data-slot="desktop-icon" data-component={`${paperBase}_desktop-only_icon`}>
                <Monitor aria-hidden="true" className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <p className={editorStyles.desktopTitle} data-slot="desktop-title" data-component={`${paperBase}_desktop-only_title`}>데스크톱에서 작성하세요</p>
                <p>
                  모바일에서는 템플릿 보기와 발송만 지원합니다. 새 템플릿은 데스크톱에서 충분한 입력 공간과
                  미리보기 환경에서 작성하는 것을 권장합니다.
                </p>
              </div>
              <Button data-component={`${paperBase}_desktop-only_back`} disabled>템플릿 목록으로</Button>
            </div>
          </ContentPaper>
        </section>
      </div>
    );
  }

  if (pathname && /^\/messages\/system-templates\/[^/]+$/.test(pathname)) {
    const base = "mobile_messages_system-templates_template-key-detail";
    const panelBase = `${base}_detail-panel`;
    return (
      <div className={editorStyles.systemTemplate} data-component={base} data-slot="system-template">
        <MobileDetailSlideUp
          name="messages-system-template-detail"
          open
          onClose={() => undefined}
          closeDisabled
          title="시스템 템플릿"
          primaryAction={{
            label: <><Send aria-hidden="true" className="h-4 w-4" />이 템플릿으로 보내기</>,
            onClick: () => undefined,
            disabled: true,
            dataComponent: `${base}_send-cta`,
          }}
        >
          <div className="message-detail" data-component={panelBase} data-slot="message-detail">
            <LoadingState label="메시지 발송 권한 확인 중" data-component={`${panelBase}_permission-status`} className="sr-only" />
            <div className="message-detail-head" data-component={`${panelBase}_summary`} data-slot="message-detail-head">
              <div className="doc-icon doc-icon-primary" data-component={`${panelBase}_summary_icon`} data-slot="doc-icon">
                <FileText aria-hidden="true" size={16} strokeWidth={2.5} />
              </div>
              <div className="message-detail-head-text" data-component={`${panelBase}_summary_text`} data-slot="message-detail-head-text">
                <div className="message-detail-title" data-component={`${panelBase}_summary_text_description`} data-slot="message-detail-title">
                  <Skeleton aria-hidden="true" className="h-[1lh] w-28" />
                </div>
                <div className="message-detail-subtitle" data-component={`${panelBase}_summary_text_type`} data-slot="message-detail-subtitle">메시지 템플릿</div>
              </div>
              <span className="badge-mini primary" data-component={`${panelBase}_summary_badge`} data-slot="badge-mini">시스템</span>
            </div>
            <InfoCard data-component={`${panelBase}_info-card`} title="메시지 내용">
              <div className="message-detail-body" data-component={`${panelBase}_info-card_content`} data-slot="message-detail-body">
                <Skeleton aria-hidden="true" className="h-[1lh] w-4/5" />
              </div>
            </InfoCard>
            <div className="info-card flex items-start gap-3" data-component={`${panelBase}_desktop-only`} data-slot="system-desktop-notice">
              <Monitor aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
              <p>
                <strong>시스템 템플릿 본문 편집·버전 롤백은 데스크톱에서만 가능합니다.</strong>
                <br />
                내용 변경이 필요하면 데스크톱에서 열어 주세요.
              </p>
            </div>
            <div className="info-card flex items-start gap-3" data-component={`${panelBase}_trigger-link`} data-slot="system-trigger-guide">
              <Workflow aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="flex-1" data-component={`${panelBase}_trigger-link_copy`}>
                <p data-slot="system-trigger-guide-title" data-component={`${panelBase}_trigger-link_copy_title`}>자동 발송 규칙 설정 (출시 예정)</p>
                <p data-slot="system-trigger-guide-description" data-component={`${panelBase}_trigger-link_copy_description`}>
                  이 템플릿의 자동 발송 ON/OFF·발송 시점은 메시지 → 자동 전송에서 관리합니다.
                </p>
              </div>
            </div>
          </div>
        </MobileDetailSlideUp>
      </div>
    );
  }

  const isAutomation = pathname?.startsWith("/messages/automation");
  const showAutomationManagement = isAutomation && canManageBranchFromAuthQuery(authUserQuery);
  const isAuthPending = authUserQuery.isPending || authUserQuery.isLoading || authUserQuery.isFetching;
  const isHistory = pathname === "/messages/history" || pathname === "/messages/scheduled";
  const activeId = isAutomation ? "triggers" : isHistory ? "history" : pathname?.includes("templates") ? "templates" : "complete";
  const title = isAutomation ? "자동 전송" : isHistory ? "발송 기록" : activeId === "templates" ? "템플릿" : "메시지 제작";
  const cardBase = isHistory ? LIST_BASE : `${CONTENT_BASE}_list-card`;
  const status = (
    <LoadingState
      label="메시지 발송 권한 확인 중"
      data-component={`${CONTENT_BASE}_permission-status`}
      className="sr-only"
    />
  );

  const list = isAutomation ? (
    <SettingsListCard
      data-component={LIST_BASE}
      title={title}
      subtitle="메시지 자동 전송 규칙을 정할 수 있어요"
      count="—"
      countLabel="규칙"
      actionLabel={showAutomationManagement ? "+ 규칙" : undefined}
      onAction={showAutomationManagement ? () => undefined : undefined}
      actionDisabled
      automationSettings={showAutomationManagement ? (
        <>
          <SettingsListItem
            data-component={`${LIST_BASE}_items_settings_registration`}
            icon={UserPlus}
            title="고객 자동 등록"
            subtitle="eformsign 계약서 도착 시 고객을 자동으로 등록합니다."
            alignControls
            showChevron={false}
            control={<SettingsSwitchSkeleton data-component={`${LIST_BASE}_items_settings_registration_trailing_switch-loading`} label="고객 자동 등록 설정을 불러오는 중" />}
          />
          <SettingsListItem
            data-component={`${LIST_BASE}_items_settings_greeting`}
            icon={MessageSquareText}
            title="인사 문자 자동 발송"
            subtitle="고객 자동 등록 후 인사 문자를 발송합니다."
            alignControls
            showChevron={false}
            control={<SettingsSwitchSkeleton data-component={`${LIST_BASE}_items_settings_greeting_trailing_switch-loading`} label="인사 문자 자동 발송 설정을 불러오는 중" />}
          />
        </>
      ) : isAuthPending ? "loading" : undefined}
    >
      <SettingsListRowsSkeleton data-component={`${LIST_BASE}_items_loading`} rowCount={5} layout="automation-rule" />
    </SettingsListCard>
  ) : (
    <ListCard
      data-component={cardBase}
      title={title}
      count={isHistory ? <ListCountSkeleton data-component={`${cardBase}_header_count_loading`} /> : undefined}
      beforeCount={isHistory ? (
        <button type="button" disabled className="list-filter-toggle" data-component={`${cardBase}_header_filter-toggle`} data-slot="list-filter-toggle">필터</button>
      ) : null}
      filters={[]}
      beforeFilters={isHistory ? (
        <div inert aria-hidden="true" className="contents">
          <FilterPills
            data-component={`${cardBase}_filters`}
            items={Object.values(MESSAGE_RECORD_STATUS_FILTER_LABELS).map(label => ({
              label,
              count: <ListCountSkeleton data-component={`${cardBase}_filters_pill_count-loading`} />,
            }))}
          />
        </div>
      ) : null}
      loadMore={false}
      className={isHistory ? "min-h-0 flex-1 !overflow-hidden !rounded-none !p-0 !shadow-none" : undefined}
    >
      {isHistory ? (
        <>
          <h3 className="section-header" data-component={`${cardBase}_body_upcoming_title`} data-slot="section-header">{MESSAGE_RECORD_ZONE_LABELS.upcoming}</h3>
          {Array.from({ length: upcomingSkeletonRows }, (_, index) => (
            <MessageHistoryRowSkeleton key={index} dataComponent={`${cardBase}_body_upcoming_row-${index + 1}`} variant="upcoming" />
          ))}
          <h3 className="section-header" data-component={`${cardBase}_body_past_title`} data-slot="section-header">{MESSAGE_RECORD_ZONE_LABELS.past}</h3>
          {Array.from({ length: 4 }, (_, index) => (
            <MessageHistoryRowSkeleton key={index} dataComponent={`${cardBase}_body_past_row-${index + 1}`} variant="past" />
          ))}
        </>
      ) : <ListRowsSkeleton data-component={`${cardBase}_body_loading`} rowCount={4} />}
    </ListCard>
  );

  return (
    <section data-component={BASE} data-slot="messages-page" data-source-component="MessagePermissionPending" className="messages-page flex min-h-0 w-full flex-1">
      <div data-component={SCREEN_BASE} className="relative flex min-h-0 w-full flex-1 overflow-hidden">
        <div data-component={CONTENT_BASE} data-slot="messages-content" className="shell-content relative min-h-0 flex-1 flex-col gap-[calc(8px*var(--glint-ui-scale,1))] !overflow-hidden">
          <MessageSectionNavPlaceholder data-component={`${CONTENT_BASE}_section-nav`} activeId={activeId} />
          {status}
          {isAutomation || isHistory ? (
            <SlidingCard
              data-component={SLIDING_BASE}
              open={false}
              onBack={() => undefined}
              backLabel={title}
              detailKey={null}
              list={list}
              detail={null}
            />
          ) : list}
        </div>
      </div>
    </section>
  );
}
