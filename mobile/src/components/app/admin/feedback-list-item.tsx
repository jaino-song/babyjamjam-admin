import { ThumbsDown, ThumbsUp } from 'lucide-react';

import { Skeleton } from '@/components/ui/skeleton';
import type { FeedbackItem } from '@/lib/api/admin';
import { cn } from '@/lib/utils';

function formatFeedbackDate(dateString: string) {
  const date = new Date(dateString);
  return date.toLocaleString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function truncateFeedbackText(text: string | null, maxLength: number) {
  if (!text) return '-';
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

interface FeedbackListItemProps {
  /** Caller-context canonical base of the feedback list, e.g. `mobile_admin_feedback_split-layout_list-panel_content_list`. */
  'data-component': string;
}

/** Loading placeholder for one row of the admin feedback list. */
export function FeedbackListItemSkeleton({ 'data-component': dataComponent }: FeedbackListItemProps) {
  return (
    <>
      <div data-component={`${dataComponent}_item_skeleton-icon`} className="w-9 h-9 rounded-2xl shrink-0 bg-v3-dim-white flex items-center justify-center">
        <Skeleton className="w-4 h-4 rounded-2xl bg-white/70" />
      </div>
      <div data-component={`${dataComponent}_item_skeleton-content`} className="flex-1 min-w-0">
        <Skeleton className="h-4 w-24 mb-1.5 bg-v3-dim-white" />
        <Skeleton className="h-3 w-32 bg-v3-dim-white" />
      </div>
      <Skeleton className="h-3 w-12 bg-v3-dim-white shrink-0" />
    </>
  );
}

/** Content of one row of the admin feedback list. */
export function FeedbackListItemContent({
  'data-component': dataComponent,
  feedback,
}: FeedbackListItemProps & { feedback: FeedbackItem }) {
  return (
    <>
      <div data-component={`${dataComponent}_item_icon`} className={cn(
        'w-9 h-9 rounded-2xl flex items-center justify-center shrink-0',
        feedback.type === 'positive' ? 'bg-emerald-50' : 'bg-red-50'
      )}>
        {feedback.type === 'positive'
          ? <ThumbsUp className="w-4 h-4 text-emerald-500" />
          : <ThumbsDown className="w-4 h-4 text-red-500" />
        }
      </div>
      <div data-component={`${dataComponent}_item_content`} className="flex-1 min-w-0">
        <p className="text-[0.8rem] font-semibold text-v3-dark truncate">
          {feedback.user.name || feedback.user.email || '익명'}
        </p>
        <p className="text-[0.7rem] text-v3-text-muted truncate">
          {truncateFeedbackText(feedback.comment, 30)}
        </p>
      </div>
      <span className="text-[0.65rem] text-v3-text-muted whitespace-nowrap">
        {formatFeedbackDate(feedback.createdAt)}
      </span>
    </>
  );
}
