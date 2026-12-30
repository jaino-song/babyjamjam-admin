"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { MESSAGE_RECORD_STATUS_FILTER_LABELS, type MessageRecordStatusFilter } from "@babyjamjam/shared";
import { Ban, CalendarClock, FilePlus2, FileText, History, Plus } from "lucide-react";
import {
  AnimatedSlotList,
  DetailPanel,
  DetailTabs,
  HeaderActionButton,
  ListPanel,
  PageSection,
  SectionNav,
  SplitLayout,
  StatsBar,
} from "@/components/app/v3";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Button } from "@/components/ui/button";
import type { SectionNavItem } from "@/components/app/v3/SectionNav";
import type { StatsBarItem } from "@/components/app/v3/StatsBar";
import type { useMessageHistoryListState } from "./useMessageHistoryListState";

export const MESSAGE_RECORD_STATUS_FILTER_TABS: { value: MessageRecordStatusFilter; label: string }[] = (
  ["all", "upcoming", "sent", "failed", "canceled"] as const
).map((value) => ({ value, label: MESSAGE_RECORD_STATUS_FILTER_LABELS[value] }));

export const TRIGGER_RULE_PANEL_CHROME = {
  list: {
    title: "자동 전송 루틴",
    subtitle: "메시지 템플릿을 자동으로 보내는 루틴만 관리합니다.",
    tabs: [
      { label: "활성화", value: "active" },
      { label: "비활성화", value: "inactive" },
    ],
  },
  detail: {
    title: "발송 규칙",
    subtitle: "메시지 발송 시점, 수신자, 메시지 템플릿을 설정해서 자동 전송을 설정할 수 있어요.",
    tabs: [
      { key: "settings", label: "규칙 설정" },
      { key: "preview", label: "미리보기" },
    ],
  },
  policyStatusClassName: "flex min-h-9 items-center justify-between gap-2 text-xs text-v3-text-muted",
  loadingCount: 5,
  /**
   * Fixes the rule list frame at the loading list's height (5 slots of 94px plus 4 gaps of 8px) so the frame
   * keeps one size whether 0, 5 or 6+ rules load. Rows past the fifth overflow the frame and scroll in the list
   * panel content, the only scroll container; the empty and error states are laid over the same frame.
   * Each slot height is floored to 1/64px, the unit browsers lay it out in, before the 5 are summed:
   * flooring the 470px total once leaves the frame a fraction of a pixel off the skeleton extent.
   */
  slotsFrameClassName:
    "h-[calc(5*round(down,calc(94px*var(--glint-ui-scale,1)),0.015625px)+32px)]",
};

interface MessagesSectionChromeProps {
  "data-component": string;
  historyState: Pick<ReturnType<typeof useMessageHistoryListState>, "isPanelLoading" | "statusCounts">;
  sections: readonly SectionNavItem[];
  activeId: string;
  isTriggerEntryPending?: boolean;
  onSelect?: (id: string) => void;
  branchTemplates?: { count: number | string; isLoading: boolean };
  children: ReactNode;
}

/** Shared messages statistics and navigation, with the page supplying its content. */
export function MessagesSectionChrome({
  "data-component": dataComponent,
  historyState,
  sections,
  activeId,
  isTriggerEntryPending,
  onSelect,
  branchTemplates,
  children,
}: MessagesSectionChromeProps) {
  const router = useRouter();
  const items: StatsBarItem[] = MESSAGE_RECORD_STATUS_FILTER_TABS.map((tab, colorIndex) => ({
    icon: tab.value === "upcoming" ? CalendarClock : tab.value === "canceled" ? Ban : History,
    value: historyState.statusCounts[tab.value],
    label: tab.label,
    counter: "건",
    colorIndex,
  }));
  if (branchTemplates) {
    items.push({
      icon: FileText,
      value: branchTemplates.count,
      label: "지점 템플릿",
      counter: "개",
      isLoading: branchTemplates.isLoading,
    });
  }
  const navItems = sections.flatMap((section) => [
    ...(section.id === "settings" ? [{ id: "template-create", label: "템플릿 만들기", icon: FilePlus2 }] : []),
    section,
  ]);
  const contentBase = `${dataComponent}_section-content`;
  const triggerSectionBase = `${contentBase}_triggers-section`;
  const triggerBase = `${triggerSectionBase}_trigger-rules`;
  const splitBase = `${triggerBase}_layout_split-layout`;
  const listBase = `${splitBase}_track_panel_list-panel`;
  const detailBase = `${splitBase}_track_panel_detail-panel`;
  const policyStatusBase = `${listBase}_top-area_sub-header_policy-status`;

  return (
    <PageSection name={dataComponent}>
      <div data-slot="page-scroll-region" data-source-component="MessagesSectionChrome" className="contents max-md:flex max-md:min-h-0 max-md:flex-1 max-md:flex-col max-md:gap-[calc(24px*var(--glint-ui-scale,1))] max-md:overflow-y-auto">
        <StatsBar
          name={dataComponent}
          showDocumentJobs="always"
          isLoading={historyState.isPanelLoading}
          items={items}
        />
        <div data-slot="page-sections" className="flex flex-1 min-h-0 flex-col gap-4 max-md:min-h-[calc(100vh-calc(160px*var(--glint-ui-scale,1)))] lg:flex-row lg:items-stretch">
          <SectionNav
            data-component={`${dataComponent}_section-nav`}
            ariaLabel="메시지 기능"
            items={navItems}
            activeId={isTriggerEntryPending ? "triggers" : activeId}
            onSelect={(id) => {
              if (id === "template-create") {
                router.push("/messages/templates/new");
              } else if (onSelect) {
                onSelect(id);
              } else {
                router.push(`/messages?section=${id}`);
              }
            }}
          />
          {isTriggerEntryPending ? (
            <div data-component={contentBase} className="flex min-h-0 min-w-0 flex-1 flex-col">
              <section
                data-component={triggerSectionBase}
                data-slot="trigger-rules-section"
                className="flex h-full min-h-0 flex-1 flex-col"
              >
                <section data-component={triggerBase} data-slot="trigger-rules" className="flex h-full min-h-0 flex-1 flex-col">
                  <div data-component={`${triggerBase}_layout`} data-slot="trigger-rules-layout" className="flex h-full min-h-0 flex-1 flex-col">
                    <fieldset disabled className="contents">
                      <SplitLayout data-component={splitBase}>
                        <ListPanel
                          data-component={listBase}
                          {...TRIGGER_RULE_PANEL_CHROME.list}
                          activeTab="active"
                          headerActions={
                            <HeaderActionButton
                              icon={Plus}
                              label="새 규칙"
                              data-component={`${listBase}_top-area_header_actions_new-rule`}
                              data-source-component="HeaderActionButton"
                              className="disabled:cursor-default disabled:opacity-60"
                            />
                          }
                          subHeader={
                            <div
                              data-component={policyStatusBase}
                              data-slot="policy-status"
                              className={TRIGGER_RULE_PANEL_CHROME.policyStatusClassName}
                            >
                              <span data-component={`${policyStatusBase}_label`}>자동 발송</span>
                              <LoadingState
                                inline
                                label="자동 전송 루틴을 불러오는 중"
                                data-component={`${policyStatusBase}_progress`}
                              />
                            </div>
                          }
                        >
                          <div data-component={`${listBase}_content_rules`} className="space-y-2 pb-2">
                            <AnimatedSlotList
                              data-component={`${listBase}_content_rules_slots`}
                              itemDataComponent={`${listBase}_content_rules_slots_rule`}
                              isLoading
                              loadingCount={TRIGGER_RULE_PANEL_CHROME.loadingCount}
                              className="space-y-2"
                              render={() => null}
                            />
                          </div>
                        </ListPanel>
                        <DetailPanel
                          data-component={detailBase}
                          title={TRIGGER_RULE_PANEL_CHROME.detail.title}
                          subtitle={TRIGGER_RULE_PANEL_CHROME.detail.subtitle}
                          isLoading
                          tabs={
                            <DetailTabs
                              tabs={TRIGGER_RULE_PANEL_CHROME.detail.tabs}
                              activeTab="settings"
                              onTabChange={() => {}}
                            />
                          }
                          loadingContent={
                            <LoadingState label="발송 규칙을 불러오는 중" data-component={`${detailBase}_main_scroll-content_loading`} />
                          }
                          footer={
                            <>
                              <Button type="button" variant="negative-outline" size="sm" width="sm" data-component={`${detailBase}_footer_delete`}>
                                삭제
                              </Button>
                              <Button type="button" variant="positive" size="sm" width="sm" data-component={`${detailBase}_footer_save`}>
                                저장
                              </Button>
                            </>
                          }
                        >
                          {null}
                        </DetailPanel>
                      </SplitLayout>
                    </fieldset>
                  </div>
                </section>
              </section>
            </div>
          ) : children}
        </div>
      </div>
    </PageSection>
  );
}
