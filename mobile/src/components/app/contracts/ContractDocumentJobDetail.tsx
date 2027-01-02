"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Send, X } from "lucide-react";

import { InfoCard, InfoRow } from "@/components/app/mobile-redesign/detail-sheet";
import { Badge } from "@/components/app/mobile-redesign/primitives";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  canOpenManualRecovery, describeJobError, DESKTOP_RECOVERY_GUIDANCE, formatJobDate,
  jobFailureReason, jobOperation, jobStatus,
} from "@/features/document-jobs/document-job-display";
import { useManualDocumentJobRecovery } from "@/features/document-jobs/useManualDocumentJobRecovery";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import type { ContractJob } from "@/lib/eformsign/document-jobs-contract";
import { RECOVERY_BRIDGE_PATH } from "@/lib/eformsign/recovery-bridge";
import { documentJobsService, isDocumentJobsBranchCurrent } from "@/services/document-jobs";

const CONFIRM = {
  retry: {
    title: "이 작업을 재시도할까요?",
    description: "계약 처리 작업을 다시 요청해요. 재시도하기 전에 기존 발송 내역을 확인해 주세요.",
    label: "재시도",
    success: "재시도를 요청했어요.",
  },
  cancel: {
    title: "이 작업을 취소할까요?",
    description: "계약서 처리 작업을 종료해요. 이미 발송된 문서는 그대로 유지돼요.",
    label: "작업 취소",
    success: "작업을 취소했어요.",
  },
};
type Command = keyof typeof CONFIRM;

const composeDeadlineFormat = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", hour: "numeric", minute: "2-digit", second: "2-digit",
});

interface Props {
  "data-component": string;
  branchId: string;
  job: ContractJob;
  actionsDisabled: boolean;
  onRefresh: () => void;
  onRecoveryActiveChange: (active: boolean) => void;
  onExitAutoFocus: () => void;
  onFinished: (message: string, contractsChanged: boolean) => void;
}

export function ContractDocumentJobDetail({
  "data-component": base, branchId, job, actionsDisabled, onRefresh, onRecoveryActiveChange, onExitAutoFocus, onFinished,
}: Props) {
  const pending = useRef<AbortController | null>(null);
  const manual = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState<Command | null>(null);
  const [busy, setBusy] = useState(false);
  const [commandError, setCommandError] = useState<string | null>(null);
  const recovery = useManualDocumentJobRecovery(branchId, job.jobId, () => onFinished("전자문서를 전송했어요.", true), onRefresh);
  const recoveryInProgress = recovery.status !== "idle";
  useLayoutEffect(() => { onRecoveryActiveChange(recoveryInProgress); }, [onRecoveryActiveChange, recoveryInProgress]);
  const available = !actionsDisabled && !recoveryInProgress && !job.claimed;
  const allowed = (command: Command) => available && (command === "retry" ? job.retryable === true : job.cancellable === true);

  useLayoutEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  const submit = async () => {
    if (!confirm || !allowed(confirm) || pending.current || !isDocumentJobsBranchCurrent(branchId)) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setCommandError(null);
    try {
      await documentJobsService[confirm](branchId, job.jobId, request.signal);
      if (pending.current === request && isDocumentJobsBranchCurrent(branchId)) onFinished(CONFIRM[confirm].success, false);
    } catch (error) {
      if (pending.current === request && isDocumentJobsBranchCurrent(branchId)) {
        setCommandError(describeJobError(error, "작업 요청 결과를 확인하지 못했어요. 목록에서 상태를 확인해 주세요."));
        onRefresh();
      }
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
        setConfirm(null);
      }
    }
  };

  const reason = jobFailureReason(job);
  const recoveryBase = `${base}_recovery`;
  const info = `${base}_info`;
  const confirmCopy = confirm ? CONFIRM[confirm] : undefined;
  const cancelJobConfirmation = () => {
    if (!pending.current) setConfirm(null);
  };
  useBackClosesLayer(confirm !== null, cancelJobConfirmation, { closeDisabled: busy });
  const checkStatus = (component: string) => (
    <>
      {recovery.status === "checking" ? <LoadingState inline size="sm" label="전송 결과 확인 중" data-component={`${component}_checking`} /> : null}
      {recovery.error ? <p role="alert" data-component={`${component}_error`} data-slot="error" className="text-sm text-v3-text">{recovery.error}</p> : null}
      {recovery.canCheck ? (
        <Button type="button" size="sm" variant="v3-outline" disabled={recovery.status === "checking"}
          onClick={recovery.verify} data-component={`${component}_verify`}>전송 결과 다시 확인</Button>
      ) : null}
    </>
  );

  return (
    <div data-component={base} data-slot="document-job" data-source-component="ContractDocumentJobDetail" className="flex flex-col gap-4 pb-4">
      <div data-component={`${base}_summary`} data-slot="summary" className="flex items-center justify-between gap-2">
        <span className="text-sm text-v3-text-muted">{jobOperation(job)}</span>
        <Badge data-component={`${base}_summary_status`} tone="orange" label={jobStatus(job)} />
      </div>
      {canOpenManualRecovery(job) && (!recoveryInProgress || recovery.status === "opening") ? (
        <Button ref={manual} type="button" variant="v3" width="lg" className="min-h-11"
          disabled={actionsDisabled || busy} loading={recovery.status === "opening"} loadingLabel="수동 전송 불러오는 중"
          data-component={`${base}_manual-send`} onClick={() => { setCommandError(null); void recovery.open(); }}>
          <Send aria-hidden="true" /> 수동 전송
        </Button>
      ) : null}
      {job.claimed && !recoveryInProgress ? (
        <p data-component={`${base}_claimed`} data-slot="claimed" className="text-sm text-v3-text-muted">수동 처리 중인 작업이에요. 잠시 후 목록에서 다시 확인해 주세요.</p>
      ) : null}
      {!job.claimed && !canOpenManualRecovery(job) && !recoveryInProgress ? (
        <p data-component={`${base}_guidance`} data-slot="guidance" className="text-sm text-v3-text-muted">{DESKTOP_RECOVERY_GUIDANCE}</p>
      ) : null}
      {!recovery.nonce ? checkStatus(recoveryBase) : null}
      <InfoCard data-component={info} title="작업 정보">
        <InfoRow data-component={`${info}_operation`} label="작업 유형" value={jobOperation(job)} />
        <InfoRow data-component={`${info}_status`} label="상태" value={jobStatus(job)} />
        {reason ? <InfoRow data-component={`${info}_reason`} label="실패 사유" value={reason} /> : null}
        <InfoRow data-component={`${info}_start`} label="작업 시작" value={formatJobDate(job.startedAt)} />
        <InfoRow data-component={`${info}_end`} label="작업 종료" value={formatJobDate(job.completedAt)} />
        <InfoRow data-component={`${info}_attempts`} label="시도 횟수" value={`${job.attempts}회`} />
      </InfoCard>
      {commandError ? <p role="alert" data-component={`${base}_command-error`} data-slot="command-error" className="text-sm text-v3-text">{commandError}</p> : null}
      {!job.claimed && !recoveryInProgress ? (
        <>
          {job.retryable === true ? (
            <Button type="button" variant="outline" width="lg" className="min-h-11" disabled={actionsDisabled || busy}
              data-component={`${base}_retry`} onClick={() => setConfirm("retry")}>재시도</Button>
          ) : null}
          {job.cancellable === true ? (
            <Button type="button" variant="neutral" width="lg" className="min-h-11 text-v3-burgundy" disabled={actionsDisabled || busy}
              data-component={`${base}_cancel`} onClick={() => setConfirm("cancel")}>취소하기</Button>
          ) : null}
        </>
      ) : null}
      {confirmCopy ? (
        <MobileTwoButtonModal open data-component={`${base}_confirmation`} title={confirmCopy.title}
          description={confirmCopy.description} cancelLabel="닫기" confirmLabel={confirmCopy.label}
          confirmVariant={confirm === "cancel" ? "destructive" : "default"} actionOrder="cancel-confirm"
          loading={busy} confirmDisabled={confirm !== null && !allowed(confirm)} onConfirm={submit}
          onCancel={cancelJobConfirmation}
          onOpenChange={next => { if (!next) cancelJobConfirmation(); }} />
      ) : null}
      {recovery.nonce ? (
        <Dialog open onOpenChange={next => { if (!next) recovery.close(); }}>
          <DialogContent showCloseButton={false} data-component={recoveryBase}
            style={{ width: "100%", maxWidth: "none" }}
            className="inset-0 z-[120] flex h-dvh max-h-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-white p-0"
            onInteractOutside={event => event.preventDefault()}
            onCloseAutoFocus={event => {
              event.preventDefault();
              if (manual.current && !manual.current.disabled) manual.current.focus({ preventScroll: true });
              else onExitAutoFocus();
            }}>
            <div data-component={`${recoveryBase}_header`} data-slot="header" className="flex shrink-0 items-center justify-between gap-2 border-b px-4 pb-3 pt-[max(env(safe-area-inset-top),0.75rem)]">
              <div>
                <DialogTitle data-component={`${recoveryBase}_header_title`}>전자문서 수동 전송</DialogTitle>
                <DialogDescription data-component={`${recoveryBase}_header_description`} className="mt-1"
                  aria-live={recovery.composeDeadline ? "polite" : undefined}>
                  {recovery.composeDeadline
                    ? `${recovery.composeClosingSoon ? "편집 시간이 1분 이하로 남았어요. " : ""}${composeDeadlineFormat.format(new Date(recovery.composeDeadline))}에 편집기가 닫혀요. 전송 전에 닫으면 작성 내용을 잃을 수 있어요.`
                    : "전송 결과가 확인되면 화면이 닫혀요."}
                </DialogDescription>
              </div>
              <Button type="button" size="icon" variant="ghost" aria-label="편집기 닫기" data-component={`${recoveryBase}_header_close`} onClick={recovery.close}>
                <X aria-hidden="true" />
              </Button>
            </div>
            {recovery.status === "checking" || recovery.error ? (
              <div data-component={`${recoveryBase}_verification`} data-slot="verification" className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
                {checkStatus(`${recoveryBase}_verification`)}
              </div>
            ) : null}
            <iframe key={recovery.nonce} ref={recovery.bindFrame}
              src={`${RECOVERY_BRIDGE_PATH}#${recovery.nonce}`} title="이폼사인 수동 전송"
              sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer"
              data-component={`${recoveryBase}_frame`} data-slot="manual-recovery-frame"
              className="min-h-0 w-full flex-1 border-0 pb-[env(safe-area-inset-bottom)]" />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
