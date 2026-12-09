import type { ReactElement } from "react";

import { FormNativeSelect } from "@/components/app/ui/form-section";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

import styles from "./ClientLegacyRecordField.module.css";

export type FirstAllocationView =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "unlinked" }
  | { kind: "no-option"; reason: "primary-required" | "secondary-unchanged" }
  | { kind: "choice"; options: { value: string; label: string }[]; value: string; canOptOut: boolean };

export interface ClientLegacyRecordFieldProps {
  id: string;
  dataComponent: string;
  view: FirstAllocationView;
  errorMessage?: string;
  disabled?: boolean;
  onSelect: (value: string) => void;
  onRetry: () => void;
}

const LOADING_LABEL = "기존 제공기록지 확인 중";
const LEAVE_UNLINKED_OPTION = { value: "leave-unlinked", label: "기존 기록지를 연결하지 않고 배정" };

export function ClientLegacyRecordField({
  id, dataComponent, view, errorMessage, disabled, onSelect, onRetry,
}: ClientLegacyRecordFieldProps): ReactElement | null {
  let content: ReactElement;

  switch (view.kind) {
    case "none":
      return null;
    case "loading":
      content = (
        <div
          id={id}
          tabIndex={-1}
          role="group"
          aria-label={LOADING_LABEL}
          data-component={`${dataComponent}_loading`}
        >
          <LoadingState inline size="sm" label={LOADING_LABEL} data-component={`${dataComponent}_loading_indicator`} />
        </div>
      );
      break;
    case "failed":
      content = (
        <div className={styles.readFailure} data-component={`${dataComponent}_read-failure`} data-slot="read-failure">
          <p
            role="status"
            className={cn(styles.message, styles.muted)}
            data-component={`${dataComponent}_read-failure_message`}
            data-slot="message"
          >
            기존 제공기록지를 확인하지 못했어요.
          </p>
          <Button
            id={id}
            type="button"
            size="sm"
            variant="v3-outline"
            disabled={disabled}
            onClick={onRetry}
            data-component={`${dataComponent}_read-failure_retry`}
          >
            다시 확인
          </Button>
        </div>
      );
      break;
    case "unlinked":
    case "no-option":
      content = (
        <p
          id={id}
          tabIndex={-1}
          role="status"
          className={cn(styles.message, view.kind === "unlinked" ? styles.muted : styles.error)}
          data-component={`${dataComponent}_message`}
          data-slot="message"
        >
          {view.kind === "unlinked"
            ? "이 변경에서는 기존 제공기록지 링크가 새 아기 기록지에 연결되지 않아요."
            : view.reason === "primary-required"
              ? "기존 제공기록지를 이어 쓰려면 지금의 주 제공인력을 아기 한 명 이상에게 배정해 주세요."
              : "기존 기록지를 연결하는 동안 보조 제공인력을 유지해 주세요."}
        </p>
      );
      break;
    case "choice": {
      const errorId = errorMessage !== undefined ? `${id}-error` : undefined;
      const guidanceId = view.canOptOut ? `${id}-opt-out` : undefined;
      const describedBy = [errorId, guidanceId].filter(Boolean).join(" ") || undefined;
      content = (
        <>
          <Label htmlFor={id} data-component={`${dataComponent}_label`}>
            기존 제공기록지를 이어 쓸 아기
          </Label>
          <FormNativeSelect
            id={id}
            data-component={`${dataComponent}_control`}
            aria-required="true"
            aria-invalid={errorId ? true : undefined}
            aria-describedby={describedBy}
            disabled={disabled}
            value={view.value}
            placeholder="아기를 선택해 주세요"
            options={view.canOptOut ? [...view.options, LEAVE_UNLINKED_OPTION] : view.options}
            onValueChange={onSelect}
          />
          {errorId && (
            <p id={errorId} className={cn(styles.message, styles.error)} data-component={`${dataComponent}_error`} data-slot="message">
              {errorMessage}
            </p>
          )}
          {view.canOptOut && (
            <p
              id={guidanceId}
              className={cn(styles.message, styles.muted)}
              data-component={`${dataComponent}_opt-out-guidance`}
              data-slot="message"
            >
              연결하지 않고 저장하면 기존 링크가 작동하지 않을 수 있어요. 서명된 기존 기록지는 별도로 남아요.
            </p>
          )}
        </>
      );
      break;
    }
  }

  return (
    <div
      className={styles.formRow}
      tabIndex={-1}
      data-component={dataComponent}
      data-slot="form-row"
      data-source-component="ClientLegacyRecordField"
    >
      {content}
    </div>
  );
}
