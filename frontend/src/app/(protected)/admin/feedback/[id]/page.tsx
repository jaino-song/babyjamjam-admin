'use client';

import { useQuery } from '@tanstack/react-query';
import { FeedbackDetail, getFeedbackDetail } from '@/lib/api/admin';
import { useRouter, useParams } from 'next/navigation';
import { FeedbackDetailView, type FeedbackDetailViewState } from './_components/feedback-detail-view';

export default function FeedbackDetailPage() {
  const router = useRouter();
  const params = useParams();
  const feedbackId = params.id as string;

  const { data: feedback, isLoading, isPaused, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['feedbackDetail', feedbackId],
    queryFn: () => getFeedbackDetail(feedbackId),
  });
  // Only a 404 means "this feedback does not exist"; any other failure is an unknown, not a deletion.
  const isNotFoundError = (error as { response?: { status?: unknown } } | null)?.response?.status === 404;
  const loadFailed = feedback === undefined && isError && !isNotFoundError;
  // The endpoint can answer with an empty result (null); that is cached data too, so a failed refresh must not hide behind it.
  const cachedResultRefreshFailed = isError && (feedback as FeedbackDetail | null | undefined) !== undefined;
  // Only a settled answer for this feedback may fill the frame; until then every value waits.
  const state: FeedbackDetailViewState = isLoading || (isPaused && feedback === undefined)
    ? 'pending'
    : feedback
      ? 'ready'
      : loadFailed
        ? 'load-failed'
        : 'not-found';

  return (
    <FeedbackDetailView
      state={state}
      feedback={feedback ?? undefined}
      isRefreshFailed={cachedResultRefreshFailed}
      isFetching={isFetching}
      onBack={() => router.push('/admin')}
      onRetry={() => void refetch()}
    />
  );
}
