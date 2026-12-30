"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Monitor, Send } from "lucide-react";
import { normalizeApiError } from "@babyjamjam/shared";

import { ContentPaper } from "@/components/app/root/content-paper";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMessageTemplate } from "@/hooks/use-message-templates";

import styles from "./MessageTemplateDetail.module.css";

const BASE = "mobile_messages_templates_edit_page";
const CONTENT_BASE = `${BASE}_content`;
const PAPER_BASE = `${CONTENT_BASE}_paper`;
const BODY_BASE = `${PAPER_BASE}_body`;
const LIST_HREF = "/messages/templates";

function BackButton({ disabled }: { disabled: boolean }) {
  return (
    <div data-component={`${CONTENT_BASE}_nav`} className="mb-4">
      {disabled ? (
        <Button data-component={`${CONTENT_BASE}_nav_back`} variant="ghost" size="icon" aria-label="템플릿 목록으로 돌아가기" disabled>
          <ArrowLeft aria-hidden="true" className="h-6 w-6" />
        </Button>
      ) : (
        <Button data-component={`${CONTENT_BASE}_nav_back`} variant="ghost" size="icon" asChild>
          <Link href={LIST_HREF} aria-label="템플릿 목록으로 돌아가기">
            <ArrowLeft aria-hidden="true" className="h-6 w-6" />
          </Link>
        </Button>
      )}
    </div>
  );
}

function MessageTemplateDetailFrame({
  permissionPending = false,
  name,
  onSend,
  children,
}: {
  permissionPending?: boolean;
  name?: string;
  onSend?: () => void;
  children: ReactNode;
}) {
  return (
    <div data-component={BASE} data-source-component="MessageTemplateDetailFrame" className="bg-background">
      <section data-component={CONTENT_BASE} className="mx-auto px-4 py-6 sm:px-6 sm:py-8 md:px-12">
        <BackButton disabled={permissionPending} />
        <ContentPaper
          data-component={PAPER_BASE}
          title="템플릿"
          subtitle="모바일에서는 보기와 발송만 지원합니다"
          disableAnimation
          className="h-[70dvh] overflow-y-auto"
        >
          <div data-component={BODY_BASE} className="space-y-4">
            <div data-component={`${BODY_BASE}_message`} data-slot="template-message" className={styles.templateMessage}>
              {name ? <h2 className="mb-2 font-bold">{name}</h2> : null}
              {children}
            </div>
            <div data-component={`${BODY_BASE}_desktop-only`} className="flex items-start gap-3 rounded-2xl border border-dashed border-v3-border bg-v3-dim-white px-4 py-3">
              <Monitor aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-v3-primary" />
              <p className="text-[0.78rem] leading-relaxed text-v3-text-muted">
                <span className="font-semibold text-v3-dark">템플릿 편집은 데스크톱에서만 가능합니다.</span>
                <br />
                이름·본문·변수 수정이 필요하면 데스크톱에서 열어 주세요.
              </p>
            </div>
            <Button data-component={`${BODY_BASE}_send-cta`} className="w-full gap-2" disabled={!onSend} onClick={onSend}>
              <Send aria-hidden="true" className="h-4 w-4" />이 템플릿으로 보내기
            </Button>
          </div>
        </ContentPaper>
      </section>
    </div>
  );
}

function TemplateDetailLoading({ label }: { label: string }) {
  return (
    <>
      <LoadingState data-component={`${BODY_BASE}_message_loading`} label={label} className="sr-only" />
      <Skeleton className="mb-4 h-4 w-28" />
      <Skeleton className="mb-2 h-3 w-4/5" />
      <Skeleton className="h-3 w-3/5" />
    </>
  );
}

export function MessageTemplateDetailPending() {
  return (
    <MessageTemplateDetailFrame permissionPending>
      <TemplateDetailLoading label="메시지 발송 권한 확인 중" />
    </MessageTemplateDetailFrame>
  );
}

export function MessageTemplateDetail({ id }: { id: string }) {
  const router = useRouter();
  const queryId = id === "." || id === ".." ? "" : encodeURIComponent(id);
  const { data: template, isLoading, isPaused, isFetching, error, refetch } = useMessageTemplate(queryId);
  const pending = isLoading || (isPaused && !template && !error);
  const notFound = !queryId || (error ? normalizeApiError(error, { operation: "read", locale: "ko-KR" }).status === 404 : !pending && !template);

  useEffect(() => {
    if (notFound) router.replace(LIST_HREF);
  }, [notFound, router]);

  return (
    <MessageTemplateDetailFrame
      name={error || notFound ? undefined : template?.name}
      onSend={!error && !notFound && template
        ? () => router.push(`/messages/new?template=${encodeURIComponent(String(template.id))}`)
        : undefined}
    >
      {notFound ? (
        <p role="status">템플릿을 찾을 수 없어 목록으로 돌아갑니다.</p>
      ) : pending ? (
        <TemplateDetailLoading label="템플릿을 불러오는 중" />
      ) : error ? (
        <QueryErrorState
          dataComponent={`${BODY_BASE}_message_error`}
          size="inline"
          title="템플릿을 불러오지 못했습니다"
          onRetry={() => void refetch()}
          isRetrying={isFetching}
        />
      ) : (
        <p
          data-component="mobile_messages_templates_edit_page_content_body_text"
          className="whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {template?.content}
        </p>
      )}
    </MessageTemplateDetailFrame>
  );
}
