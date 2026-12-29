'use client';

import { useQuery } from '@tanstack/react-query';
import { getFeedbackDetail } from '@/lib/api/admin';
import { useRouter, useParams } from 'next/navigation';
import { FeedbackDetailView, type FeedbackDetailViewState } from './_components/feedback-detail-view';

export default function FeedbackDetailPage() {
  const router = useRouter();
  const params = useParams();
  const feedbackId = params.id as string;

  const { data: feedback, isLoading, error, isError, isPaused, isFetching, refetch } = useQuery({
    queryKey: ['feedbackDetail', feedbackId],
    queryFn: () => getFeedbackDetail(feedbackId),
  });

  const isNotFound = (error as { response?: { status?: number } } | null)?.response?.status === 404;
  // Only a settled answer for this feedback may fill the frame; until then every value waits.
  const state: FeedbackDetailViewState = isLoading || (isPaused && feedback === undefined)
    ? 'pending'
    : feedback
      ? 'ready'
      : isError && !isNotFound
        ? 'load-failed'
        : 'not-found';

  return (
    <FeedbackDetailView
      state={state}
      feedback={feedback ?? undefined}
      isRefreshFailed={isError && feedback !== undefined && feedback !== null}
      isFetching={isFetching}
      onBack={() => router.push('/admin/feedback')}
      onRetry={() => void refetch()}
    />
  );
}
