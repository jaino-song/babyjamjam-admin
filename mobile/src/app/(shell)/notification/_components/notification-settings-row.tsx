import type { ReactNode } from "react";
import { Minus, type LucideIcon } from "lucide-react";

import { SettingsSwitchSkeleton } from "@/components/app/mobile-redesign/settings/SettingsListCard";
import { Skeleton } from "@/components/ui/skeleton";

interface NotificationSettingsRowProps {
  /** Canonical data-component value for this row. */
  dataComponent: string;
  label: string;
  icon: LucideIcon;
  tone: "primary" | "orange" | "green" | "purple" | "muted" | "burgundy";
  description: ReactNode;
  rightContent?: ReactNode;
  /** Description text is still unknown; keep the row frame and wait with a skeleton line. */
  isDescriptionPending?: boolean;
  /** Switch state is still unknown; keep the control slot and wait with a switch-sized skeleton. */
  isControlPending?: boolean;
  /** Accessible name of the pending control. */
  pendingControlLabel?: string;
  /** Switch state could not be determined; keep the control slot and show a non-interactive unavailable marker, never an off switch. */
  isControlUnavailable?: boolean;
  /** Accessible name of the unavailable control. */
  unavailableControlLabel?: string;
  className?: string;
}

export function NotificationSettingsRow({
  dataComponent,
  label,
  icon: Icon,
  tone,
  description,
  rightContent,
  isDescriptionPending = false,
  isControlPending = false,
  pendingControlLabel = "설정을 불러오는 중",
  isControlUnavailable = false,
  unavailableControlLabel = "설정 상태를 확인할 수 없음",
  className,
}: NotificationSettingsRowProps) {
  return (
    <div
      className={`list-item notification-settings-row ${className ?? ""}`}
      data-component={dataComponent}
      data-slot="notification-settings-row"
      data-source-component="NotificationSettingsRow"
    >
      <div
        className={`trigger-icon trigger-icon-${tone}`}
        data-component={`${dataComponent}_icon`}
        data-slot="trigger-icon"
      >
        <Icon size={18} strokeWidth={2.5} />
      </div>

      <div className="trigger-info" data-component={`${dataComponent}_info`} data-slot="trigger-info">
        <div className="trigger-title" data-component={`${dataComponent}_info_title`} data-slot="trigger-title">
          {label}
        </div>
        <div className="trigger-meta" data-component={`${dataComponent}_info_meta`} data-slot="trigger-meta">
          {isDescriptionPending ? (
            <Skeleton
              data-component={`${dataComponent}_info_meta_skeleton`}
              aria-hidden="true"
              className="h-[calc(0.66rem*1.35)] w-[calc(190px*var(--glint-ui-scale,1))] max-w-full rounded-[4px]"
            />
          ) : description}
        </div>
      </div>

      {rightContent ? (
        <div
          className="notification-row-control"
          data-component={`${dataComponent}_control`}
          data-slot="notification-row-control"
          data-state={isControlPending ? "pending" : isControlUnavailable ? "unavailable" : "ready"}
        >
          {isControlPending ? (
            <div
              data-component={`${dataComponent}_control_pending`}
              className="flex h-[44px] w-[44px] items-center justify-center"
            >
              <SettingsSwitchSkeleton data-component={`${dataComponent}_control_pending_switch`} label={pendingControlLabel} />
            </div>
          ) : isControlUnavailable ? (
            <div
              data-component={`${dataComponent}_control_unavailable`}
              className="flex h-[44px] w-[44px] items-center justify-center"
            >
              <span
                role="img"
                aria-label={unavailableControlLabel}
                data-component={`${dataComponent}_control_unavailable_marker`}
                className="flex h-[calc(23.4px*var(--glint-ui-scale,1))] w-[calc(41.4px*var(--glint-ui-scale,1))] items-center justify-center rounded-full bg-v3-border/50 text-v3-text-muted"
              >
                <Minus size={14} strokeWidth={2.5} aria-hidden="true" />
              </span>
            </div>
          ) : rightContent}
        </div>
      ) : null}
    </div>
  );
}
