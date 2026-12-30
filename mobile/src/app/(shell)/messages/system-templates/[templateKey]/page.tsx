'use client';

import Link from 'next/link';
import { use } from 'react';
import { normalizeApiError } from '@babyjamjam/shared';
import { FileText, Monitor, Send, Workflow } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { LoadingState } from '@/components/app/ui/LoadingState';
import { InfoCard } from '@/components/app/mobile-redesign/detail-sheet';
import { MobileDetailSlideUp } from '@/components/app/mobile-redesign/mobile-detail-slideup';
import { useSystemTemplate } from '@/features/system-templates/hooks';
import { QueryErrorState } from '@/components/app/ui/QueryErrorState';
import { Skeleton } from '@/components/ui/skeleton';
import styles from '@/components/app/messages/MessagePermissionPending.module.css';

export function buildSystemTemplateSendHref(templateKey: string, content: string) {
  const params = new URLSearchParams({ template: templateKey, body: content });
  return `/messages/new?${params.toString()}`;
}

export default function EditSystemTemplatePage({ params }: { params: Promise<{ templateKey: string }> }) {
  const { templateKey } = use(params);
  const router = useRouter();
  const { data: template, branchId, isLoading, isPaused, isError, error, refetch, isFetching } = useSystemTemplate(templateKey);
  const isNotFound = !branchId || (isError && normalizeApiError(error, { operation: 'read', locale: 'ko-KR' }).status === 404);
  const isLoadError = isError && !isNotFound;

  const isPending = isLoading || (isPaused && template === undefined);
  const loadedTemplate = !isPending && !isNotFound ? template : undefined;
  const base = "mobile_messages_system-templates_template-key-detail";
  const panelBase = `${base}_detail-panel`;
  const canSend = Boolean(loadedTemplate?.content.trim());

  const handleSend = () => {
    if (!loadedTemplate || !canSend) return;
    router.push(buildSystemTemplateSendHref(loadedTemplate.templateKey, loadedTemplate.content));
  };

  return (
    <div className={styles.systemTemplate} data-component={base} data-slot="system-template">
      <MobileDetailSlideUp
        name="messages-system-template-detail"
        open
        onClose={() => router.back()}
        title={loadedTemplate?.name ?? "시스템 템플릿"}
        primaryAction={isPending || loadedTemplate ? {
          label: <><Send aria-hidden="true" className="h-4 w-4" />이 템플릿으로 보내기</>,
          onClick: handleSend,
          disabled: !canSend,
          dataComponent: `${base}_send-cta`,
        } : undefined}
      >
        {isPending || loadedTemplate ? (
          <div className="message-detail" data-component={panelBase} data-slot="message-detail">
            {isPending ? (
              <LoadingState label="시스템 템플릿을 불러오는 중" data-component={`${panelBase}_loading`} className="sr-only" />
            ) : null}
            {loadedTemplate && isLoadError ? (
              <QueryErrorState
                dataComponent="mobile_messages_system-templates_template-key-detail_detail-panel_load-error"
                size="inline"
                title="최신 정보를 불러오지 못했습니다"
                onRetry={() => void refetch()}
                isRetrying={isFetching}
              />
            ) : null}
            <div className="message-detail-head" data-slot="message-detail-head" data-component="mobile_messages_system-templates_template-key-detail_detail-panel_summary">
              <div className="doc-icon doc-icon-primary" data-slot="doc-icon" data-component="mobile_messages_system-templates_template-key-detail_detail-panel_summary_icon">
                <FileText aria-hidden="true" size={16} strokeWidth={2.5} />
              </div>
              <div
                className="message-detail-head-text"
                data-slot="message-detail-head-text"
                data-component="mobile_messages_system-templates_template-key-detail_detail-panel_summary_text"
              >
                <div
                  className="message-detail-title"
                  data-slot="message-detail-title"
                  data-component="mobile_messages_system-templates_template-key-detail_detail-panel_summary_text_description"
                >
                  {loadedTemplate ? loadedTemplate.description : <Skeleton aria-hidden="true" className="h-[1lh] w-28" />}
                </div>
                <div
                  className="message-detail-subtitle"
                  data-slot="message-detail-subtitle"
                  data-component="mobile_messages_system-templates_template-key-detail_detail-panel_summary_text_type"
                >
                  메시지 템플릿
                </div>
              </div>
              <span className="badge-mini primary" data-slot="badge-mini" data-component="mobile_messages_system-templates_template-key-detail_detail-panel_summary_badge">
                시스템
              </span>
            </div>

            <InfoCard data-component="mobile_messages_system-templates_template-key-detail_detail-panel_info-card" title="메시지 내용">
              <div className="message-detail-body" data-component={`${panelBase}_info-card_content`} data-slot="message-detail-body">
                {loadedTemplate ? loadedTemplate.content : <Skeleton aria-hidden="true" className="h-[1lh] w-4/5" />}
              </div>
            </InfoCard>

            {loadedTemplate?.requiredVariables && loadedTemplate.requiredVariables.length > 0 ? (
              <InfoCard data-component="mobile_messages_system-templates_template-key-detail_detail-panel_info-card-2" title="필수 변수">
                <div className="flex flex-wrap gap-2" data-component="mobile_messages_system-templates_template-key-detail_detail-panel_info-card-2_variables">
                  {loadedTemplate.requiredVariables.map((variable) => (
                    <span
                      key={variable.key}
                      className="badge-mini muted"
                      data-slot="system-template-variable"
                      title={variable.description}
                    >
                      <code className="font-mono">#&#123;{variable.key}&#125;</code>
                      <span className="ml-1">· {variable.label}</span>
                    </span>
                  ))}
                </div>
              </InfoCard>
            ) : null}

            <div
              data-component="mobile_messages_system-templates_template-key-detail_detail-panel_desktop-only"
              className="info-card flex items-start gap-3"
              data-slot="system-desktop-notice"
            >
              <Monitor aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
              <p>
                <strong>시스템 템플릿 본문 편집·버전 롤백은 데스크톱에서만 가능합니다.</strong>
                <br />
                내용 변경이 필요하면 데스크톱에서 열어 주세요.
              </p>
            </div>

            <Link
              href="/messages/automation"
              data-component="mobile_messages_system-templates_template-key-detail_detail-panel_trigger-link"
              className="info-card flex items-start gap-3"
              data-slot="system-trigger-guide"
              inert={isPending}
              prefetch={isPending ? false : undefined}
            >
              <Workflow aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="flex-1" data-component="mobile_messages_system-templates_template-key-detail_detail-panel_trigger-link_copy">
                <p data-slot="system-trigger-guide-title" data-component={`${panelBase}_trigger-link_copy_title`}>자동 발송 규칙 설정 (출시 예정)</p>
                <p data-slot="system-trigger-guide-description" data-component={`${panelBase}_trigger-link_copy_description`}>
                  이 템플릿의 자동 발송 ON/OFF·발송 시점은 메시지 → 자동 전송에서 관리합니다.
                </p>
              </div>
            </Link>
          </div>
        ) : isLoadError ? (
          <QueryErrorState
            dataComponent={`${base}_error`}
            title="템플릿을 불러오지 못했습니다"
            onRetry={() => void refetch()}
            isRetrying={isFetching}
          />
        ) : (
          <div className="detail-empty-state" data-component={`${base}_error`} data-slot="detail-empty-state">
            템플릿을 찾을 수 없습니다.
          </div>
        )}
      </MobileDetailSlideUp>
    </div>
  );
}
