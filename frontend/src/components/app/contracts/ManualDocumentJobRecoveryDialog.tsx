"use client";

import { useCallback, useRef, useSyncExternalStore } from 'react';

import { FormDialogShell } from '@/components/app/ui/FormDialogShell';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useManualDocumentJobRecovery } from '@/features/document-jobs/useManualDocumentJobRecovery';
import { RECOVERY_BRIDGE_PATH } from '@/lib/eformsign/recovery-bridge';

export interface ManualDocumentJobRecoveryDialogProps {
  jobId: string; onClose: () => void; 'data-component'?: string; onCloseAutoFocus?: (event: Event) => void;
}
const subscribeHydration = () => () => {};
const composeDeadlineFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
function focusJobsTrigger(event: Event) {
  const trigger = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="document-jobs-trigger"]'))
    .find(node => node.isConnected && !node.closest('[inert]') && !node.hasAttribute('disabled'));
  if (trigger) { event.preventDefault(); trigger.focus({ preventScroll: true }); }
}
export function ManualDocumentJobRecoveryDialog(props: ManualDocumentJobRecoveryDialogProps): React.ReactElement | null {
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  return hydrated ? <EmbeddedManualDocumentJobRecoveryDialog {...props} onCloseAutoFocus={props.onCloseAutoFocus ?? focusJobsTrigger} /> : null;
}
function EmbeddedManualDocumentJobRecoveryDialog({ jobId, onClose, onCloseAutoFocus, 'data-component': base }: ManualDocumentJobRecoveryDialogProps) {
  const dialogMounted = useRef(false);
  const recovery = useManualDocumentJobRecovery(jobId, () => {
    onClose();
    // Without a mounted Dialog, Radix cannot restore focus. Wait for the panes to lose inert.
    if (!dialogMounted.current) setTimeout(() => {
      // Radix normally pauses the parent focus trap while the nested Dialog returns focus.
      const keepReturnedFocus = (event: FocusEvent) => event.stopPropagation();
      document.addEventListener('focusin', keepReturnedFocus, true);
      try { onCloseAutoFocus?.(new Event('closeAutoFocus', { cancelable: true })); }
      finally { document.removeEventListener('focusin', keepReturnedFocus, true); }
    }, 0);
  });
  const markDialogMounted = useCallback((node: HTMLDivElement | null) => {
    if (node) dialogMounted.current = true;
  }, []);
  const sub = (suffix: string) => base ? `${base}_${suffix}` : undefined;
  if (!recovery.nonce && !recovery.verification) return null;
  const hasComposeEditor = recovery.nonce && recovery.composeDeadline;
  return <Dialog open onOpenChange={open => { if (!open) recovery.close(); }}>
    <FormDialogShell size="recovery" title="전자문서 수동 전송" description="전송 결과가 확인되면 화면이 닫혀요."
      data-component={base} onCloseAutoFocus={onCloseAutoFocus}>
      <div ref={markDialogMounted} data-component={sub('body')} data-slot="manual-recovery-body" data-source-component="ManualDocumentJobRecoveryDialog" className="flex h-full min-h-0 flex-col">
        {hasComposeEditor ? (
          <Alert variant={recovery.composeClosingSoon ? 'warning' : 'info'} role="status" aria-live="polite"
            data-component={sub('body_deadline')} data-slot="deadline" className="shrink-0">
            <AlertDescription>
              {recovery.composeClosingSoon ? '편집 시간이 1분 이하로 남았어요. ' : ''}
              {composeDeadlineFormat.format(new Date(hasComposeEditor))}에 편집기가 닫혀요. 전송 전에 닫으면 작성 내용을 잃을 수 있어요.
            </AlertDescription>
          </Alert>
        ) : null}
        {recovery.verification?.status === 'checking' ? (
          <div role="status" aria-label="전송 결과 확인 중" data-component={sub('body_checking')} data-slot="checking" className="flex justify-center py-12">
            <Spinner aria-hidden="true" />
          </div>
        ) : null}
        {recovery.verification?.status === 'retry' ? (
          <div data-component={sub('body_verification')} data-slot="verification" className="flex flex-col items-start gap-3">
            <Alert variant="warning" data-component={sub('body_verification_notice')}>
              <AlertDescription>{recovery.verification.message}</AlertDescription>
            </Alert>
            <Button type="button" size="sm" variant="outline" data-component={sub('body_verification_verify')} onClick={recovery.verify}>
              전송 결과 다시 확인
            </Button>
          </div>
        ) : null}
        {recovery.nonce ? (
          <iframe key={recovery.nonce} ref={recovery.setFrame} src={`${RECOVERY_BRIDGE_PATH}#${recovery.nonce}`} title="이폼사인 수동 전송"
            sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" onLoad={recovery.onLoad}
            data-component={sub('frame')} data-slot="manual-recovery-frame" data-source-component="ManualDocumentJobRecoveryDialog"
            className="min-h-0 w-full flex-1 border-0" />
        ) : null}
      </div>
    </FormDialogShell>
  </Dialog>;
}
