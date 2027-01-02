'use client';

import { useMemo, useState } from 'react';

import { useQuery } from '@tanstack/react-query';
import { getFeedbackList, getFeedbackStats, FeedbackItem } from '@/lib/api/admin';
import { cn } from '@/lib/utils';
import { MessageSquare, ThumbsUp, ThumbsDown } from 'lucide-react';
import { StatsBar, ListPanel, AnimatedSlotList, ListEmptyState } from '@/components/app/v3';
import { QueryErrorState } from '@/components/app/ui/QueryErrorState';
import { FeedbackListItemContent, FeedbackListItemSkeleton } from '@/components/app/admin/feedback-list-item';

import styles from './page.module.css';

type FilterType = 'all' | 'positive' | 'negative';

const FEEDBACK_BASE = 'mobile_admin_feedback';
const FEEDBACK_LIST_PANEL = `${FEEDBACK_BASE}_split-layout_list-panel`;
const FEEDBACK_LIST = `${FEEDBACK_LIST_PANEL}_content_list`;

const filterItems = [
  { label: '전체', value: 'all' },
  { label: '긍정적', value: 'positive' },
  { label: '부정적', value: 'negative' },
];

export default function AdminFeedbackPage() {

  const [filterType, setFilterType] = useState<FilterType>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const { data: stats, isLoading: statsLoading, isPaused: statsPaused, isError: statsError, isFetching: statsFetching, refetch: statsRefetch } = useQuery({
    queryKey: ['feedbackStats'],
    queryFn: getFeedbackStats,
  });

  const { data: feedbackData, isLoading: feedbackLoading, isPaused: feedbackPaused, isError: feedbackError, isFetching: feedbackFetching, refetch } = useQuery({
    queryKey: ['feedbackList', 1, filterType],
    queryFn: () => getFeedbackList(1, 100, filterType === 'all' ? undefined : filterType),
  });

  const feedbackList = useMemo(() => feedbackData?.data ?? [], [feedbackData?.data]);

  const filteredList = useMemo(() => {
    if (!searchQuery.trim()) return feedbackList;
    const q = searchQuery.trim().toLowerCase();
    return feedbackList.filter((f) =>
      f.user.name?.toLowerCase().includes(q) ||
      f.user.email?.toLowerCase().includes(q) ||
      f.comment?.toLowerCase().includes(q)
    );
  }, [feedbackList, searchQuery]);

  const isFeedbackLoading = feedbackLoading || (feedbackPaused && feedbackData === undefined);
  const hasFeedbackAlert = feedbackError && (feedbackData !== undefined || !isFeedbackLoading);
  const retryFeedback = () => {
    void refetch();
    if (statsError) void statsRefetch();
  };
  const isFeedbackRetrying = feedbackFetching || (statsError && statsFetching);

  return (
    <section data-component={FEEDBACK_BASE} data-slot="admin-feedback-content" className={cn(styles.adminFeedbackContent, "flex flex-col gap-3")}>
      {!hasFeedbackAlert && statsError && stats === undefined && (
        <QueryErrorState
          dataComponent={`${FEEDBACK_BASE}_stats-error`}
          size="inline"
          title="피드백 통계를 불러오지 못했습니다"
          onRetry={() => void statsRefetch()}
          isRetrying={statsFetching}
        />
      )}
      {!hasFeedbackAlert && statsError && stats !== undefined && (
        <QueryErrorState
          dataComponent={`${FEEDBACK_BASE}_stats-cached-error`}
          size="inline"
          title="최신 정보를 불러오지 못했습니다"
          onRetry={() => void statsRefetch()}
          isRetrying={statsFetching}
        />
      )}
      <StatsBar
        data-component={`${FEEDBACK_BASE}_stats`}
        isLoading={statsLoading || (statsPaused && stats === undefined)}
        items={[
          { icon: ThumbsUp, value: stats === undefined ? '—' : stats.positive, label: '긍정적', counter: stats === undefined ? undefined : '건', colorIndex: 1 },
          { icon: ThumbsDown, value: stats === undefined ? '—' : stats.negative, label: '부정적', counter: stats === undefined ? undefined : '건', colorIndex: 2 },
        ]}
      />

      <ListPanel data-component={FEEDBACK_LIST_PANEL}
        title="피드백 목록"
        tabs={filterItems}
        activeTab={filterType}
        onTabChange={(v) => setFilterType(v as FilterType)}
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="사용자, 코멘트 검색..."
      >
        {feedbackError && feedbackData !== undefined && (
          <QueryErrorState
            dataComponent={`${FEEDBACK_LIST_PANEL}_content_cached-error`}
            size="inline"
            title="최신 정보를 불러오지 못했습니다"
            onRetry={retryFeedback}
            isRetrying={isFeedbackRetrying}
          />
        )}
        {!isFeedbackLoading && feedbackError && feedbackData === undefined ? (
          <QueryErrorState
            dataComponent={`${FEEDBACK_LIST_PANEL}_content_error`}
            title="피드백을 불러오지 못했습니다"
            onRetry={retryFeedback}
            isRetrying={isFeedbackRetrying}
          />
        ) : !isFeedbackLoading && filteredList.length === 0 ? (
          <ListEmptyState
            icon={MessageSquare}
            message={searchQuery ? '검색 결과가 없습니다' : '피드백이 없습니다'}
            hint={searchQuery ? '다른 검색어로 다시 찾아보세요.' : '등록된 피드백이 여기에 표시됩니다.'}
          />
        ) : (
          <AnimatedSlotList<FeedbackItem>
            data-component={FEEDBACK_LIST}
            items={filteredList}
            isLoading={isFeedbackLoading}
            loadingCount={5}
            className="space-y-2"
            slotClassName={({ isLoading: slotLoading }) =>
              cn(
                'flex items-center gap-3 p-3 rounded-2xl transition-all duration-200 bg-white border-2 border-transparent',
                !slotLoading && 'cursor-pointer hover:bg-v3-primary-light/50 hover:border-v3-primary/30'
              )
            }
            getSlotHref={(feedback) => `/admin/feedback/${feedback.id}`}
            render={({ item: feedback, isLoading: slotLoading }) => {
              if (slotLoading) {
                return <FeedbackListItemSkeleton data-component={FEEDBACK_LIST} />;
              }

              if (!feedback) return null;

              return <FeedbackListItemContent data-component={FEEDBACK_LIST} feedback={feedback} />;
            }}
          />
        )}
      </ListPanel>
    </section>
  );
}
