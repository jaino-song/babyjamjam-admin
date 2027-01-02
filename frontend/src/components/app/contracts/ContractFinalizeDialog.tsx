"use client";

import { FormField, FormTextInput } from "@/components/app/ui/form-section";
import {
  HeadlessProgressStepper,
  type HeadlessProgressState,
  type HeadlessProgressStep,
} from "@/components/app/eformsign/HeadlessProgressStepper";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatIsoDateInput } from "@/lib/date/format-iso-input";

const FINALIZE_PROGRESS_STEPS: readonly HeadlessProgressStep[] = [
  { key: "client-started", label: "전자문서 클라이언트 시작", errorLabel: "전자문서 클라이언트 시작 실패" },
  { key: "info-inserted", label: "서비스 종료일 적용중", errorLabel: "서비스 종료일 적용 실패" },
  { key: "creating", label: "전자문서 최종 확인중", errorLabel: "전자문서 최종 확인 실패" },
  { key: "sent", label: "전자문서 처리 완료", errorLabel: "전자문서 처리 실패" },
];

const SERVICE_RECORD_FINALIZE_PROGRESS_STEPS: readonly HeadlessProgressStep[] =
  FINALIZE_PROGRESS_STEPS.filter((step) => step.key !== "info-inserted");

const INITIAL_FINALIZE_PROGRESS: HeadlessProgressState = {
  step: null,
  completed: false,
  failed: false,
};

interface ContractFinalizeDialogProps {
  "data-component": string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentId: string;
  isServiceRecord?: boolean;
  isPending: boolean;
  endDate: string;
  onEndDateChange: (endDate: string) => void;
  canSubmit: boolean;
  onSubmit: () => void;
}

/** 최종 확인: the service completion date is confirmed before the contract's review is completed. */
export function ContractFinalizeDialog({
  "data-component": dataComponent,
  open,
  onOpenChange,
  documentId,
  isServiceRecord = false,
  isPending,
  endDate,
  onEndDateChange,
  canSubmit,
  onSubmit,
}: ContractFinalizeDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{isServiceRecord ? "제공기록지 검토" : "최종 확인"}</DialogTitle>
          <DialogDescription>
            {isServiceRecord
              ? "제공기록지를 완료 처리하고 있습니다."
              : "서비스 완료일을 수정한 뒤 확정해 주세요."}
          </DialogDescription>
        </DialogHeader>
        {isPending ? (
          <div
            data-component={`${dataComponent}_progress-section`}
            className="flex justify-center py-[calc(8px*var(--glint-ui-scale,1))]"
          >
            <HeadlessProgressStepper
              steps={isServiceRecord ? SERVICE_RECORD_FINALIZE_PROGRESS_STEPS : FINALIZE_PROGRESS_STEPS}
              progress={INITIAL_FINALIZE_PROGRESS}
              ariaLabel={
                isServiceRecord
                  ? "제공기록지 검토 진행 상태"
                  : "전자계약서 최종 확인 진행 상태"
              }
              data-component={`${dataComponent}_progress`}
              testIdPrefix="contracts-finalize-progress"
              className="w-full max-w-[calc(320px*var(--glint-ui-scale,1))]"
            />
          </div>
        ) : (
          <>
            <FormField
              data-component={`${dataComponent}_end-date-field`}
              className="pb-[calc(8px*var(--glint-ui-scale,1))]"
              htmlFor={`contract-finalize-end-date-${documentId}`}
              label="서비스 완료일"
            >
              <FormTextInput
                data-component={`${dataComponent}_end-date-field_input`}
                id={`contract-finalize-end-date-${documentId}`}
                type="text"
                inputMode="numeric"
                placeholder="YYYY-MM-DD"
                pattern="\d{4}-\d{2}-\d{2}"
                value={endDate}
                onChange={(event) => onEndDateChange(formatIsoDateInput(event.target.value))}
              />
            </FormField>
            <DialogFooter className="sm:justify-stretch">
              <Button
                variant="neutral"
                size="sm"
                className="flex-1"
                onClick={() => onOpenChange(false)}
              >
                취소
              </Button>
              <Button
                variant="positive"
                size="sm"
                className="flex-1"
                onClick={onSubmit}
                disabled={!canSubmit}
              >
                완료
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
