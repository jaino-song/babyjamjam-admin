"use client";

import { Fragment, type ReactElement } from "react";

import {
  SettingsListCard,
  SettingsListItem as SharedSettingsListItem,
  SettingsListRowsSkeleton,
  SettingsSwitchSkeleton,
} from "@/components/app/mobile-redesign/settings/SettingsListCard";
import { ListCountSkeleton } from "@/components/app/mobile-redesign/primitives";
import { StatusPill } from "@/components/app/ui/status-badge";
import { Switch } from "@/components/ui/switch";

import styles from "./SettingsListCard.module.css";
import type { SettingsListItem } from "./settings-items";

export interface SettingsListProps {
  "data-component": string;
  items: SettingsListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToggle: (id: string, active: boolean) => void;
  togglingItemId?: string | null;
  isLoading: boolean;
  policiesPending?: boolean;
  policiesError?: boolean;
  onRetryPolicies?: () => void;
  approvalError?: boolean;
  onRetryApproval?: () => void;
}

export function SettingsList({
  "data-component": dataComponent,
  items,
  selectedId,
  onSelect,
  onToggle,
  togglingItemId = null,
  isLoading,
  policiesPending = false,
  policiesError = false,
  onRetryPolicies,
  approvalError = false,
  onRetryApproval,
}: SettingsListProps): ReactElement {
  const sub = (suffix: string) => `${dataComponent}_${suffix}`;

  return (
    <SettingsListCard
      data-component={dataComponent}
      title="설정"
      count={(
        <span data-slot="settings-list-count" className={styles.settingsListCount}>
          {isLoading ? (
            <ListCountSkeleton data-component={sub("header_title-row_count_loading")} />
          ) : `${items.length}개`}
        </span>
      )}
      subtitle="메시지에 관련된 설정들을 정할 수 있어요"
    >
      {items.map((item) => {
        const itemBase = sub(`item-${item.id}`);
        const controlBase = `${itemBase}_trailing_control`;
        const isTenantApplication = item.kind === "tenant-application";
        const isSwitchChecked = item.active;

        return (
          <Fragment key={item.id}>
            {policiesPending && item.kind === "client-registration-policy" ? (
              <SettingsListRowsSkeleton data-component={sub("items_loading")} rowCount={5} />
            ) : null}
            <SharedSettingsListItem
              data-component={itemBase}
              icon={item.icon}
              title={item.title}
              subtitle={item.subtitlePending ? (
                <ListCountSkeleton data-component={`${itemBase}_copy_subtitle_loading`} />
              ) : item.subtitle}
              isSelected={selectedId === item.id}
              onSelect={() => onSelect(item.id)}
              control={item.statusPending ? (
                <SettingsSwitchSkeleton data-component={`${controlBase}_switch-loading`} label={`${item.title} 설정을 불러오는 중`} />
              ) : isTenantApplication || item.unavailable ? (
                <StatusPill
                  data-component={`${controlBase}_status`}
                  variant="primary"
                  className="pointer-events-none !rounded-[calc(999px*var(--glint-ui-scale,1))] !border-[calc(1px*var(--glint-ui-scale,1))] !border-v3-primary/15 !bg-v3-primary-light !px-[calc(8px*var(--glint-ui-scale,1))] !py-[calc(4px*var(--glint-ui-scale,1))] !text-[calc(0.62rem*var(--glint-ui-scale,1))] !text-v3-primary"
                >
                  {item.statusLabel}
                </StatusPill>
              ) : (
                <Switch
                  data-component={`${controlBase}_switch`}
                  thumbDataComponent={`${controlBase}_switch_thumb`}
                  aria-label={`${item.title} 활성화`}
                  checked={isSwitchChecked}
                  disabled={item.disabled || togglingItemId !== null}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
                  onCheckedChange={(active) => onToggle(item.id, active)}
                  className="[--v3-ui-scale:var(--glint-ui-scale,1)]"
                />
              )}
            />
          </Fragment>
        );
      })}

      {approvalError || policiesError ? (
        <div
          data-component={sub("items_query-error")}
          className="flex items-center justify-between gap-[calc(12px*var(--glint-ui-scale,1))] rounded-[calc(14px*var(--glint-ui-scale,1))] border-[calc(1px*var(--glint-ui-scale,1))] border-v3-border bg-v3-dim-white px-[calc(12px*var(--glint-ui-scale,1))] py-[calc(10px*var(--glint-ui-scale,1))]"
          role="alert"
        >
          <span
            data-component={sub("items_query-error_message")}
            className="min-w-0 text-[calc(0.68rem*var(--glint-ui-scale,1))] font-semibold leading-[calc(0.95rem*var(--glint-ui-scale,1))] text-v3-text-muted"
          >
            {approvalError
              ? "메시지 발송 신청 상태를 불러오지 못했습니다"
              : "자동 전송 정책을 불러오지 못했습니다"}
          </span>
          <button
            data-component={sub("items_query-error_retry")}
            type="button"
            aria-label={approvalError ? "신청 상태 재시도" : "재시도"}
            className="min-h-[calc(36px*var(--glint-ui-scale,1))] shrink-0 cursor-pointer rounded-[calc(10px*var(--glint-ui-scale,1))] bg-v3-primary-light px-[calc(10px*var(--glint-ui-scale,1))] text-[calc(0.68rem*var(--glint-ui-scale,1))] font-bold text-v3-primary outline-none transition-colors active:bg-v3-primary/15 focus-visible:ring-[calc(3px*var(--glint-ui-scale,1))] focus-visible:ring-v3-primary/10"
            onClick={approvalError ? onRetryApproval : onRetryPolicies}
          >
            재시도
          </button>
        </div>
      ) : null}
    </SettingsListCard>
  );
}
