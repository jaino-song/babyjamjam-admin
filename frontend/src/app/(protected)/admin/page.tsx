'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getFeedbackList, getFeedbackStats, getFeedbackDetail, FeedbackItem, SessionMessage } from '@/lib/api/admin';
import { matchesSearchQuery } from '@/lib/search/korean-search';
import { cn } from '@/lib/utils';
import { MessageSquare, ThumbsUp, ThumbsDown } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { QueryErrorState } from '@/components/app/ui/QueryErrorState';
import { StatsBar, SplitLayout, ListPanel, DetailPanel, InfoCard, InfoRow, AnimatedSlotList, AnimatedSlotListItemContent, EmptyState, PageSection, DetailSkeleton, ListEmptyState } from '@/components/app/v3';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AGENT_SAFE_MARKDOWN_LINK_COMPONENTS } from '@/components/app/chat/agent-markdown-link-components';

type FilterType = 'all' | 'positive' | 'negative';

const filterItems = [
  { label: '전체', value: 'all' },
  { label: '긍정적', value: 'positive' },
  { label: '부정적', value: 'negative' },
];

export default function AdminFeedbackPage() {
  const [filterType, setFilterType] = useState<FilterType>('all');
  const [selectedFeedbackId, setSelectedFeedbackId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const { data: stats, isLoading: statsQueryLoading, isPaused: statsPaused } = useQuery({
    queryKey: ['feedbackStats'],
    queryFn: getFeedbackStats,
  });
  // A stat from a query with no data (loading, paused or failed) is unknown, never 0.
  const statsLoading = statsQueryLoading || (statsPaused && stats === undefined);
  const statValue = (pick: (s: NonNullable<typeof stats>) => number | undefined): string | number =>
    stats === undefined ? '—' : pick(stats) ?? 0;

  const {
    data: feedbackData,
    isLoading: feedbackQueryLoading,
    isPaused: feedbackPaused,
    isError: feedbackError,
    isFetching: feedbackFetching,
    refetch: refetchFeedback,
  } = useQuery({
    queryKey: ['feedbackList', 1, filterType],
    queryFn: () => getFeedbackList(1, 100, filterType === 'all' ? undefined : filterType),
  });
  const hasFeedbackData = feedbackData !== undefined;
  const feedbackLoading = feedbackQueryLoading || (feedbackPaused && !hasFeedbackData);

  const filteredList = useMemo(() => {
    const feedbackList = feedbackData?.data ?? [];
    if (!searchQuery.trim()) return feedbackList;
    return feedbackList.filter(f =>
      matchesSearchQuery(searchQuery, [f.user.name, f.user.email, f.comment])
    );
  }, [feedbackData?.data, searchQuery]);

  const selectedFeedback = useMemo(() => {
    if (!selectedFeedbackId) return null;
    return filteredList.find(f => f.id === selectedFeedbackId) ?? null;
  }, [selectedFeedbackId, filteredList]);

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleString('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const truncateText = (text: string | null, maxLength: number) => {
    if (!text) return '-';
    return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
  };

  return (
    <PageSection name="desktop_admin_page">
      <StatsBar
        name="desktop_admin_page" showDocumentJobs="whenActive"
        isLoading={statsLoading}
        items={[
          { icon: MessageSquare, value: statValue(s => s.total), label: '전체', counter: '건' },
          { icon: ThumbsUp, value: statValue(s => s.positive), label: '긍정적', counter: '건', colorIndex: 1 },
          { icon: ThumbsDown, value: statValue(s => s.negative), label: '부정적', counter: '건', colorIndex: 2 },
        ]}
      />

      <SplitLayout data-component="desktop_admin_page_split-layout">
        <ListPanel data-component="desktop_admin_page_split-layout_list-panel"
          title="피드백 목록"
          tabs={filterItems}
          activeTab={filterType}
          onTabChange={(v) => { setFilterType(v as FilterType); setSelectedFeedbackId(null); }}
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="사용자, 코멘트 검색..."
          emptyState={!feedbackLoading && filteredList.length === 0 ? (
            feedbackError && !hasFeedbackData ? (
              <QueryErrorState
                dataComponent="desktop_admin_page_split-layout_list-panel_load-error"
                size="panel"
                className="pointer-events-auto"
                title="피드백을 불러오지 못했습니다"
                onRetry={() => void refetchFeedback()}
                isRetrying={feedbackFetching}
              />
            ) : (
              <ListEmptyState message={searchQuery ? '검색 결과가 없습니다' : '피드백이 없습니다'} />
            )
          ) : undefined}
        >
          {feedbackError && hasFeedbackData ? (
            <QueryErrorState
              dataComponent="desktop_admin_page_split-layout_list-panel_load-error"
              size="inline"
              title="최신 정보를 불러오지 못했습니다"
              onRetry={() => void refetchFeedback()}
              isRetrying={feedbackFetching}
            />
          ) : null}
          <AnimatedSlotList<FeedbackItem>
              items={filteredList}
              isLoading={feedbackLoading}
              loadingCount={5}
              className="space-y-2"
              getSlotState={({ item, isLoading: slotLoading }) => {
                const isActive = !slotLoading && item && selectedFeedback?.id === item.id;
                return {
                  isActive: Boolean(isActive),
                  isInteractive: !slotLoading && Boolean(item),
                };
              }}
              onSlotClick={(feedback) => setSelectedFeedbackId(feedback.id)}
              render={({ item: feedback, isLoading: slotLoading }) => {
                if (slotLoading) {
                  return (
                    <>
                      <div data-component="desktop_admin_page_split-layout_list-panel_admin-list-item-skeleton-icon" className="w-9 h-9 rounded-[calc(10px*var(--glint-ui-scale,1))] shrink-0 bg-v3-dim-white flex items-center justify-center">
                        <Skeleton className="w-4 h-4 rounded-md bg-white/70" />
                      </div>
                      <div data-component="desktop_admin_page_split-layout_list-panel_admin-list-item-skeleton-content" className="flex-1 min-w-0">
                        <Skeleton className="h-4 w-24 mb-1.5 bg-v3-dim-white" />
                        <Skeleton className="h-3 w-32 bg-v3-dim-white" />
                      </div>
                      <Skeleton className="h-3 w-12 bg-v3-dim-white shrink-0" />
                    </>
                  );
                }
                if (!feedback) return null;
                return (
                  <AnimatedSlotListItemContent
                    dataComponent="desktop_admin_page_split-layout_list-panel_admin-list-item"
                    icon={feedback.type === 'positive' ? ThumbsUp : ThumbsDown}
                    iconContainerClassName={feedback.type === 'positive' ? 'bg-emerald-50' : 'bg-red-50'}
                    iconClassName={feedback.type === 'positive' ? 'text-emerald-500' : 'text-red-500'}
                    title={feedback.user.name || feedback.user.email || '익명'}
                    subtitle={truncateText(feedback.comment, 30)}
                    status={
                      <span className="whitespace-nowrap text-[calc(10.4px*var(--glint-ui-text-scale,1))] text-v3-text-muted">
                        {formatDate(feedback.createdAt)}
                      </span>
                    }
                  />
                );
              }}
            />
        </ListPanel>

        {feedbackLoading ? (
          <DetailSkeleton
            name="desktop_admin_page_split-layout_track_panel_detail-skeleton"
            headerActions={0}
            sections={[
              { titleWidth: 'w-16', rows: ['w-1/2', 'w-2/3', 'w-1/3', 'w-1/2'] },
              { titleWidth: 'w-20', rows: ['w-3/4', 'w-full', 'w-2/3'] },
            ]}
          />
        ) : selectedFeedback ? (
          <FeedbackDetail feedback={selectedFeedback} formatDate={formatDate} />
        ) : (
          <EmptyState data-component="desktop_admin_page_split-layout_track_panel_detail-panel" icon={MessageSquare} message="피드백을 선택하면 상세 정보가 표시됩니다" />
        )}
      </SplitLayout>
    </PageSection>
  );
}

function FeedbackDetail({ feedback, formatDate }: { feedback: FeedbackItem; formatDate: (d: string) => string }) {
  const {
    data: detail,
    isLoading: detailQueryLoading,
    isPaused: detailPaused,
    isError: detailError,
    isFetching: detailFetching,
    refetch: refetchDetail,
  } = useQuery({
    queryKey: ['feedbackDetail', feedback.id],
    queryFn: () => getFeedbackDetail(feedback.id),
  });
  const hasDetail = detail !== undefined;
  const detailLoading = detailQueryLoading || (detailPaused && !hasDetail);

  return (
    <DetailPanel data-component="desktop_admin_page_split-layout_track_panel_detail-panel"
      title={feedback.type === 'positive' ? '긍정적 피드백' : '부정적 피드백'}
      badges={
        <span className={cn(
          'inline-flex items-center rounded-[calc(50px*var(--glint-ui-scale,1))] px-3 py-1 text-[calc(0.65rem*var(--glint-ui-text-scale,1))] font-semibold',
          feedback.type === 'positive'
            ? 'bg-emerald-50 text-emerald-600'
            : 'bg-red-50 text-red-600'
        )}>
          {feedback.type === 'positive' ? '👍 긍정적' : '👎 부정적'}
        </span>
      }
      subtitle={<>작성일: {formatDate(feedback.createdAt)}</>}
    >
      <div data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content" className="space-y-5">
        <InfoCard data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card" title="피드백 정보">
          <InfoRow data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card_body_row" label="유형" value={feedback.type === 'positive' ? '긍정적' : '부정적'} />
          <InfoRow data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card_body_row" label="사용자" value={feedback.user.name || feedback.user.email || '익명'} />
          <InfoRow data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card_body_row" label="날짜" value={formatDate(feedback.createdAt)} />
          <InfoRow data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card_body_row" label="코멘트" value={feedback.comment || '-'} />
        </InfoCard>

        {detailError && hasDetail ? (
          <QueryErrorState
            dataComponent="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_detail-load-error"
            size="inline"
            title="최신 정보를 불러오지 못했습니다"
            onRetry={() => void refetchDetail()}
            isRetrying={detailFetching}
          />
        ) : null}

        {detailLoading ? (
          <InfoCard data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card-2" title="대화 내역">
            <div data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card-2_body_loading-messages" className="space-y-3">
              {[1, 2, 3].map(i => (
                <div key={i} data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card-2_body_loading-messages_message" className="space-y-2">
                  <Skeleton className="h-3 w-20 bg-v3-dim-white" />
                  <Skeleton className="h-12 w-full bg-v3-dim-white rounded-[calc(14px*var(--glint-ui-scale,1))]" />
                </div>
              ))}
            </div>
          </InfoCard>
        ) : detailError && !hasDetail ? (
          <QueryErrorState
            dataComponent="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_detail-load-error"
            size="inline"
            title="대화 내역을 불러오지 못했습니다"
            onRetry={() => void refetchDetail()}
            isRetrying={detailFetching}
          />
        ) : detail?.session?.messages && detail.session.messages.length > 0 ? (
          <InfoCard data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card-3" title="대화 내역">
            <div data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card-3_body_messages" className="space-y-3">
              {detail.session.messages.map((message: SessionMessage) => {
                const isHighlighted = message.id === detail.message.id;
                const isUser = message.role === 'user';

                return (
                  <div
                    data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card-3_body_messages_card"
                    key={message.id}
                    className={cn(
                      'rounded-[calc(14px*var(--glint-ui-scale,1))] p-3 text-[calc(0.8rem*var(--glint-ui-text-scale,1))]',
                      isHighlighted
                        ? 'ring-2 ring-amber-400 bg-amber-50'
                        : isUser
                          ? 'bg-v3-primary-light'
                          : 'bg-v3-dim-white'
                    )}
                  >
                     <div data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card-3_body_messages_card_meta" className="flex items-center gap-2 mb-1.5">
                      <span className={cn(
                        'text-[calc(0.7rem*var(--glint-ui-text-scale,1))] font-semibold',
                        isHighlighted ? 'text-amber-600' : isUser ? 'text-v3-primary' : 'text-v3-text-muted'
                      )}>
                        {isUser ? '사용자' : 'AI 어시스턴트'}
                      </span>
                      <span className="text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
                        {formatDate(message.timestamp)}
                      </span>
                      {isHighlighted && (
                        <span className="text-[calc(0.65rem*var(--glint-ui-text-scale,1))] font-bold text-amber-500 ml-auto">⭐ 피드백 대상</span>
                      )}
                    </div>
                    {isUser ? (
                      <p className="text-v3-text whitespace-pre-wrap break-words">{message.content}</p>
                    ) : (
                       <div data-component="desktop_admin_page_split-layout_track_panel_detail-panel_main_scroll-content_admin-detail-content_info-card-3_body_messages_card_content" className="prose prose-sm max-w-none text-v3-text">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={{
                            ...AGENT_SAFE_MARKDOWN_LINK_COMPONENTS,
                            p: ({ children }) => <p className="mb-2 last:mb-0 leading-relaxed text-[calc(0.8rem*var(--glint-ui-text-scale,1))]">{children}</p>,
                            ul: ({ children }) => <ul className="list-disc pl-4 mb-2 space-y-1 text-[calc(0.8rem*var(--glint-ui-text-scale,1))]">{children}</ul>,
                            ol: ({ children }) => <ol className="list-decimal pl-4 mb-2 space-y-1 text-[calc(0.8rem*var(--glint-ui-text-scale,1))]">{children}</ol>,
                            li: ({ children }) => <li className="leading-relaxed">{children}</li>,
                            code: ({ className, children }) => {
                              const isInline = !className;
                              return isInline ? (
                                <code className="bg-white/60 text-v3-dark px-1 py-0.5 rounded text-[calc(0.75rem*var(--glint-ui-text-scale,1))] font-mono">{children}</code>
                              ) : (
                                <code className={className}>{children}</code>
                              );
                            },
                            pre: ({ children }) => <pre className="bg-v3-dark text-white p-3 rounded-[calc(10px*var(--glint-ui-scale,1))] overflow-x-auto mb-2 text-[calc(0.75rem*var(--glint-ui-text-scale,1))]">{children}</pre>,
                          }}
                        >
                          {message.content}
                        </ReactMarkdown>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </InfoCard>
        ) : null}
      </div>
    </DetailPanel>
  );
}
