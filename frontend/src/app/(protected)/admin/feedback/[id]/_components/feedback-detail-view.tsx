'use client';

import type { ReactElement } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { AGENT_SAFE_MARKDOWN_LINK_COMPONENTS } from '@/components/app/chat/agent-markdown-link-components';
import { QueryErrorState } from '@/components/app/ui/QueryErrorState';
import { Skeleton } from '@/components/ui/skeleton';
import type { FeedbackDetail, SessionMessage } from '@/lib/api/admin';

const BASE = 'desktop_admin-feedback_detail';
const CONTENT = `${BASE}_content`;
const INFO = `${CONTENT}_info`;
const CHAT = `${CONTENT}_chat`;
const LOAD_ERROR = `${CHAT}_list_load-error`;
const NOT_FOUND = `${CHAT}_list_not-found`;

/**
 * pending: the response has not arrived (loading, or paused before any data).
 * ready: a feedback record is shown. load-failed / not-found: final states without a record.
 */
export type FeedbackDetailViewState = 'pending' | 'ready' | 'load-failed' | 'not-found';

export interface FeedbackDetailViewProps {
  state: FeedbackDetailViewState;
  /** Only read when `state` is `ready`. */
  feedback?: FeedbackDetail;
  /** A refresh failed while a result (record or empty) is still on screen. */
  isRefreshFailed?: boolean;
  isFetching: boolean;
  onBack: () => void;
  onRetry: () => void;
}

function formatDate(dateString: string): string {
  const date = new Date(dateString);
  return date.toLocaleString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * A value slot that keeps its geometry: a skeleton while the response is pending, and the same-sized
 * empty box once the load has ended without a record (so no stale or invented value ever shows).
 */
function InfoRowSkeleton({ dataComponent, className, isSettled = false }: { dataComponent: string; className: string; isSettled?: boolean }): ReactElement {
  if (isSettled) {
    return <div data-component={dataComponent.replace(/_skeleton$/, '_empty')} aria-hidden="true" className={className} />;
  }
  return <Skeleton data-component={dataComponent} aria-hidden="true" className={className} />;
}

function MessageBubble({ message, isHighlighted }: { message: SessionMessage; isHighlighted: boolean }): ReactElement {
  const isUser = message.role === 'user';
  const ROW = `${CHAT}_list_row-${message.id}`;

  return (
    <div
      data-component={ROW}
      className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
    >
      <div
        data-component={`${ROW}_bubble`}
        className={`max-w-[80%] rounded-lg p-4 ${isHighlighted
            ? 'ring-2 ring-warning bg-warning/10'
            : isUser
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-foreground'
          }`}
      >
        <div data-component={`${ROW}_bubble_meta`} className="flex items-center gap-2 mb-2">
          <span className={`text-xs font-medium ${isHighlighted
              ? 'text-warning'
              : isUser
                ? 'text-primary-foreground/80'
                : 'text-muted-foreground'
            }`}>
            {isUser ? '사용자' : 'AI 어시스턴트'}
          </span>
          <span className={`text-xs ${isHighlighted
              ? 'text-warning/80'
              : isUser
                ? 'text-primary-foreground/60'
                : 'text-muted-foreground/80'
            }`}>
            {formatDate(message.timestamp)}
          </span>
          {isHighlighted && (
            <span className="text-xs font-bold text-warning ml-auto">
              ⭐ 피드백 대상
            </span>
          )}
        </div>
        {isUser ? (
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        ) : (
          <div data-component={`${ROW}_bubble_content`} className={`prose prose-sm max-w-none ${isHighlighted ? 'prose-yellow' : 'prose-neutral dark:prose-invert'
            }`}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                ...AGENT_SAFE_MARKDOWN_LINK_COMPONENTS,
                p: ({ children }) => (
                  <p className="mb-3 last:mb-0 leading-relaxed">{children}</p>
                ),
                ul: ({ children }) => (
                  <ul className="list-disc pl-5 mb-3 space-y-1">{children}</ul>
                ),
                ol: ({ children }) => (
                  <ol className="list-decimal pl-5 mb-3 space-y-1">{children}</ol>
                ),
                li: ({ children }) => (
                  <li className="leading-relaxed">{children}</li>
                ),
                code: ({ className, children }) => {
                  const isInline = !className;
                  return isInline ? (
                    <code className="bg-muted text-foreground px-1.5 py-0.5 rounded text-sm font-mono">
                      {children}
                    </code>
                  ) : (
                    <code className={className}>{children}</code>
                  );
                },
                pre: ({ children }) => (
                  <pre className="bg-card-foreground text-card p-4 rounded-lg overflow-x-auto mb-3">
                    {children}
                  </pre>
                ),
                h1: ({ children }) => (
                  <h1 className="text-xl font-bold mb-3 mt-4 first:mt-0">{children}</h1>
                ),
                h2: ({ children }) => (
                  <h2 className="text-lg font-bold mb-2 mt-3 first:mt-0">{children}</h2>
                ),
                h3: ({ children }) => (
                  <h3 className="text-base font-bold mb-2 mt-3 first:mt-0">{children}</h3>
                ),
                table: ({ children }) => (
                  <div data-component={`${ROW}_bubble_content_table`} className="overflow-x-auto mb-3">
                    <table className="min-w-full border-collapse border border-border">
                      {children}
                    </table>
                  </div>
                ),
                th: ({ children }) => (
                  <th className="border border-border bg-muted px-3 py-2 text-left font-semibold">
                    {children}
                  </th>
                ),
                td: ({ children }) => (
                  <td className="border border-border px-3 py-2">{children}</td>
                ),
                blockquote: ({ children }) => (
                  <blockquote className="border-l-4 border-border pl-4 italic my-3 text-muted-foreground">
                    {children}
                  </blockquote>
                ),
              }}
            >
              {message.content}
            </ReactMarkdown>
          </div>
        )}
      </div>
    </div>
  );
}

function ChatBubbleSkeleton({ dataComponent, align }: { dataComponent: string; align: 'start' | 'end' }): ReactElement {
  return (
    <div data-component={dataComponent} aria-hidden="true" className={`flex ${align === 'end' ? 'justify-end' : 'justify-start'}`}>
      <Skeleton className="h-24 w-4/5 rounded-lg" />
    </div>
  );
}

/**
 * One persistent frame for the whole feedback detail route: the back button, the "피드백 정보" and
 * "대화 내역" cards and every label stay mounted from the first render. Only the values that
 * come from the response (rating, user, date, comment, conversation) wait.
 */
export function FeedbackDetailView({
  state,
  feedback,
  isRefreshFailed = false,
  isFetching,
  onBack,
  onRetry,
}: FeedbackDetailViewProps): ReactElement {
  const isPending = state === 'pending';
  const record = state === 'ready' ? feedback : undefined;
  // A terminal state without a record: the cards stay, the values stay empty, the outcome shows in the chat area.
  const isSettled = state === 'load-failed' || state === 'not-found';

  return (
    <div
      data-component={BASE}
      data-source-component="FeedbackDetailView"
      data-state={state}
      aria-busy={isPending || undefined}
      className="min-h-screen bg-muted/50 p-8"
    >
      <div data-component={CONTENT} className="max-w-4xl mx-auto">
        <button
          type="button"
          onClick={onBack}
          data-component={`${CONTENT}_back`}
          className="mb-8 text-primary hover:text-primary/80 font-medium flex items-center gap-2 transition-colors"
        >
          ←
        </button>
        {isRefreshFailed && (
          <QueryErrorState
            dataComponent={`${CONTENT}_load-error`}
            size="inline"
            title="최신 정보를 불러오지 못했습니다"
            onRetry={onRetry}
            isRetrying={isFetching}
          />
        )}
        {isPending && (
          <span role="status" data-component={`${CONTENT}_loading`} className="sr-only">피드백을 불러오는 중</span>
        )}

        <div data-component={INFO} className="bg-card rounded-lg shadow p-6 mb-6">
          <h2 className="text-xl font-bold text-foreground mb-4">피드백 정보</h2>
          <div
            data-component={`${INFO}_grid`}
            role="region"
            aria-label="피드백 정보 내용"
            tabIndex={0}
            className="h-48 space-y-3 overflow-y-auto overscroll-contain"
          >
            <div data-component={`${INFO}_grid_type`} className="flex items-center gap-3">
              <span className="text-sm font-medium text-muted-foreground w-24 shrink-0">유형:</span>
              {record ? (
                <span data-component={`${INFO}_grid_type_value`} className="flex items-center gap-2">
                  <span className="text-2xl">{record.type === 'positive' ? '👍' : '👎'}</span>
                  <span className="font-medium text-foreground">
                    {record.type === 'positive' ? '긍정적' : '부정적'}
                  </span>
                </span>
              ) : (
                <InfoRowSkeleton dataComponent={`${INFO}_grid_type_value_skeleton`} className="h-8 w-28 rounded-lg" isSettled={isSettled} />
              )}
            </div>
            <div data-component={`${INFO}_grid_user`} className="flex items-start gap-3">
              <span className="text-sm font-medium text-muted-foreground w-24 shrink-0">사용자:</span>
              {record ? (
                <div
                  data-component={`${INFO}_grid_user_value`}
                  role="region"
                  aria-label="사용자 정보"
                  tabIndex={0}
                  className="h-11 min-w-0 flex-1 overflow-y-auto overscroll-contain"
                >
                  <p className="break-words font-medium text-foreground">
                    {record.user.name || '익명'}
                  </p>
                  {record.user.email && (
                    <p className="break-all text-sm text-muted-foreground">{record.user.email}</p>
                  )}
                </div>
              ) : (
                <div data-component={`${INFO}_grid_user_value`} className="flex h-11 min-w-0 flex-1 flex-col overflow-hidden">
                  <InfoRowSkeleton dataComponent={`${INFO}_grid_user_value_name_skeleton`} className="h-6 w-32 max-w-full rounded-lg" isSettled={isSettled} />
                  <InfoRowSkeleton dataComponent={`${INFO}_grid_user_value_email_skeleton`} className="mt-0.5 h-4 w-44 max-w-full rounded-lg" isSettled={isSettled} />
                </div>
              )}
            </div>
            <div data-component={`${INFO}_grid_date`} className="flex items-center gap-3">
              <span className="text-sm font-medium text-muted-foreground w-24 shrink-0">날짜:</span>
              {record ? (
                <span data-component={`${INFO}_grid_date_value`} className="min-w-0 flex-1 text-foreground">{formatDate(record.createdAt)}</span>
              ) : (
                <InfoRowSkeleton dataComponent={`${INFO}_grid_date_value_skeleton`} className="h-6 w-40 max-w-full rounded-lg" isSettled={isSettled} />
              )}
            </div>
            {/* The comment is optional: its presence is unknown until the response arrives. */}
            {record?.comment && (
              <div data-component={`${INFO}_grid_comment`} className="flex items-start gap-3">
                <span className="text-sm font-medium text-muted-foreground w-24 shrink-0">코멘트:</span>
                <p className="text-foreground flex-1">{record.comment}</p>
              </div>
            )}
          </div>
        </div>

        <div data-component={CHAT} className="bg-card rounded-lg shadow p-6">
          <h2 className="text-xl font-bold text-foreground mb-6">대화 내역</h2>
          <div
            data-component={`${CHAT}_list`}
            role="region"
            aria-label="대화 메시지"
            tabIndex={0}
            className="h-[min(60vh,32rem)] space-y-4 overflow-y-auto overscroll-contain"
          >
            {record ? (
              record.session.messages.map((message: SessionMessage) => (
                <MessageBubble key={message.id} message={message} isHighlighted={message.id === record.message.id} />
              ))
            ) : state === 'load-failed' ? (
              <QueryErrorState
                dataComponent={LOAD_ERROR}
                title="피드백을 불러오지 못했습니다"
                onRetry={onRetry}
                isRetrying={isFetching}
              />
            ) : state === 'not-found' ? (
              <div data-component={NOT_FOUND} className="bg-card rounded-lg shadow p-12 text-center">
                <p className="text-destructive text-lg font-medium mb-2">피드백을 찾을 수 없습니다</p>
                <p className="text-muted-foreground">요청하신 피드백이 존재하지 않거나 삭제되었습니다.</p>
              </div>
            ) : (
              <>
                <ChatBubbleSkeleton dataComponent={`${CHAT}_list_skeleton_user`} align="end" />
                <ChatBubbleSkeleton dataComponent={`${CHAT}_list_skeleton_assistant`} align="start" />
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
