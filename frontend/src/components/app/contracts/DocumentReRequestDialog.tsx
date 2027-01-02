"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { normalizeApiError } from "@babyjamjam/shared";

import { FormField, FormHelperText, FormTextInput } from "@/components/app/ui/form-section";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { canReRequestStatus } from "@/lib/eformsign/re-request";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { formatKoreanPhoneNumber, normalizeKoreanPhoneDigits } from "@/lib/phone";
import { eformsignApi, withEformsignReauth } from "@/services/api";

interface ReRequestVariables {
  stepType: string;
  stepSeq: string;
  /** Digits, only when the user typed another number. */
  editedPhone: string | null;
}

interface DocumentReRequestDialogProps {
  "data-component": string;
  documentId: string;
  customerName: string;
  /** The document's own detail; undefined until it has loaded. */
  detail: EformsignDocument | undefined;
  /** Only a settled, successful detail may back a submission. */
  isDetailCurrent: boolean;
  /** Re-read at submit time: the cache may have moved on since the last render. */
  isRenderedDetailSettled: () => boolean;
  /** Set while the detail cannot be read; the dialog then offers a retry. */
  detailError?: { onRetry: () => void; isRetrying: boolean };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Sends the current participant their signing request again, optionally to another number. */
export function DocumentReRequestDialog({
  "data-component": dataComponent,
  documentId,
  customerName,
  detail,
  isDetailCurrent,
  isRenderedDetailSettled,
  detailError,
  open,
  onOpenChange,
}: DocumentReRequestDialogProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const mutation = useMutation({
    mutationFn: ({ stepType, stepSeq, editedPhone }: ReRequestVariables) =>
      withEformsignReauth(() =>
        eformsignApi.reRequestDocument(documentId, {
          stepType,
          stepSeq,
          comment: "재요청입니다.",
          recipientPhone: editedPhone !== null
            ? { countryCode: "+82", phoneNumber: editedPhone }
            : undefined,
        }),
      ),
    onSuccess: () => {
      onOpenChange(false);
      void queryClient.invalidateQueries({ queryKey: ["eformsign-documents"] });
      // A client's own documents: the same row in the client detail.
      void queryClient.invalidateQueries({ queryKey: ["eformsign-docs", "client"] });
      toast({
        variant: "success",
        description: `${customerName}님에게 전자문서 작성을 재요청했어요`,
      });
    },
    onError: (error) => {
      // Registered problem message (verified) or locally authored copy —
      // upstream internals are never rendered.
      const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
      toast({
        variant: "destructive",
        description: normalized.verified ? normalized.message : "재요청하지 못했어요",
      });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>재요청</DialogTitle>
          <DialogDescription>
            {customerName} 님에게 전자문서 작성을 재요청 할까요?
          </DialogDescription>
        </DialogHeader>
        {/* Also above an already loaded form: a failed refresh is what keeps its button locked. */}
        {detailError ? (
          <QueryErrorState
            dataComponent={`${dataComponent}_detail-error`}
            size="inline"
            title="문서의 최신 상태를 불러오지 못했습니다"
            onRetry={detailError.onRetry}
            isRetrying={detailError.isRetrying}
          />
        ) : null}
        {detail ? (
          <ReRequestForm
            dataComponent={dataComponent}
            documentId={documentId}
            detail={detail}
            isDetailCurrent={isDetailCurrent}
            isPending={mutation.isPending}
            onCancel={() => onOpenChange(false)}
            onSubmit={(variables) => {
              if (isRenderedDetailSettled()) mutation.mutate(variables);
            }}
          />
        ) : detailError ? null : (
          <LoadingState label="불러오는 중" data-component={`${dataComponent}_loading`} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Mounted once per opening, so every opening starts from the current recipient and no edit. */
function ReRequestForm({
  dataComponent,
  documentId,
  detail,
  isDetailCurrent,
  isPending,
  onCancel,
  onSubmit,
}: {
  dataComponent: string;
  documentId: string;
  detail: EformsignDocument;
  isDetailCurrent: boolean;
  isPending: boolean;
  onCancel: () => void;
  onSubmit: (variables: ReRequestVariables) => void;
}) {
  const stepType = detail.current_status?.step_type ?? "";
  const stepSeq = detail.current_status?.step_index ?? "";
  const recipient = detail.current_status?.step_recipients?.[0];
  const initialPhone = normalizeKoreanPhoneDigits(recipient?.sms);
  // Who the re-request goes to: a replacement recipient with the same number is still another person.
  const recipientIdentity = JSON.stringify([
    recipient?.recipient_type ?? null,
    recipient?.id ?? null,
    recipient?.name ?? null,
    initialPhone,
  ]);
  // Only what the user typed is an override. The edit is bound to the recipient and step it was
  // typed against: when a refetch moves either, the stale edit is dropped and the field shows
  // the current recipient, so an untouched earlier number is never sent as a change.
  const recipientKey = `${stepType}|${stepSeq}|${recipientIdentity}`;
  // The recipient and step this opening was confirmed against. When a refetch moves either,
  // submission stays locked until the user confirms the new recipient.
  const [confirmedKey, setConfirmedKey] = useState(recipientKey);
  const [phoneEdit, setPhoneEdit] = useState<{ key: string; digits: string } | null>(null);
  const activeEdit = phoneEdit?.key === recipientKey ? phoneEdit : null;
  if (phoneEdit && !activeEdit) setPhoneEdit(null);
  const phoneDigits = activeEdit?.digits ?? initialPhone;
  const hasEditedPhone = activeEdit !== null && phoneDigits !== initialPhone;
  const isPhoneInvalid = hasEditedPhone && (phoneDigits.length < 10 || phoneDigits.length > 11);
  const isRecipientChanged = confirmedKey !== recipientKey;
  // A voided contract is closed: no re-request, whatever step the provider code still reports.
  const canReRequest = detail.display_status !== "voided" && canReRequestStatus(detail.current_status);
  const canSubmit = isDetailCurrent && canReRequest && !isPhoneInvalid && !isRecipientChanged && !isPending;
  const phoneId = `contract-rerequest-phone-${documentId}`;
  const phoneErrorId = `contract-rerequest-phone-error-${documentId}`;

  return (
    <>
      <FormField
        data-component={`${dataComponent}_phone-field`}
        className="pb-[calc(8px*var(--glint-ui-scale,1))]"
        htmlFor={phoneId}
        label="전송 전화번호"
      >
        <FormTextInput
          data-component={`${dataComponent}_phone-field_input`}
          id={phoneId}
          type="tel"
          inputMode="numeric"
          placeholder="010-1234-5678"
          value={formatKoreanPhoneNumber(phoneDigits)}
          onChange={(event) =>
            setPhoneEdit({
              key: recipientKey,
              digits: normalizeKoreanPhoneDigits(event.target.value).slice(0, 11),
            })
          }
          maxLength={20}
          className="h-[calc(48px*var(--glint-ui-scale,1))] px-[calc(16px*var(--glint-ui-scale,1))]"
          error={isPhoneInvalid}
          aria-describedby={isPhoneInvalid ? phoneErrorId : undefined}
        />
        {isPhoneInvalid && (
          <FormHelperText
            id={phoneErrorId}
            data-component={`${dataComponent}_phone-field_error`}
            tone="error"
          >
            전송할 전화번호를 올바르게 입력해 주세요.
          </FormHelperText>
        )}
      </FormField>
      {isRecipientChanged && (
        <div
          data-component={`${dataComponent}_recipient-changed`}
          role="alert"
          className="flex flex-col items-start gap-[calc(8px*var(--glint-ui-scale,1))]"
        >
          <FormHelperText data-component={`${dataComponent}_recipient-changed_message`} tone="error">
            수신자나 단계가 바뀌었어요. 전송 전화번호를 확인한 뒤 다시 재요청해 주세요.
          </FormHelperText>
          <Button
            variant="neutral"
            size="sm"
            data-component={`${dataComponent}_recipient-changed_confirm`}
            onClick={() => setConfirmedKey(recipientKey)}
          >
            변경 확인
          </Button>
        </div>
      )}
      <DialogFooter>
        <Button variant="neutral" onClick={onCancel} disabled={isPending}>
          취소
        </Button>
        <Button
          variant="positive"
          onClick={() => {
            if (canSubmit) onSubmit({ stepType, stepSeq, editedPhone: hasEditedPhone ? phoneDigits : null });
          }}
          disabled={!canSubmit}
        >
          재요청
        </Button>
      </DialogFooter>
    </>
  );
}
