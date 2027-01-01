"use client";

import { isAxiosError } from 'axios';
import { useCallback, useEffect, useRef, useState } from 'react';

import { toast } from '@/hooks/use-toast';
import { eformsignApi } from '@/services/eformsign';
import {
  createRecoveryBridgeClose, createRecoveryBridgeComposeInit, createRecoveryBridgeInit,
  createRecoveryBridgeNonce, isRecoveryBridgeEvent,
} from '@/lib/eformsign/recovery-bridge';
import { matchesManualRecoveryClaim, openManualRecoveryResponseSchema, verifyManualRecoveryResponseSchema, type OpenManualRecoveryResponse } from '@/lib/eformsign/manual-recovery-contract';

import { useDocumentJobs } from './DocumentJobsProvider';
import { DOCUMENT_JOB_MANUAL_RECOVERY_UNSUPPORTED } from './service-record-recovery-copy';

const COPY = {
  sent: '전자문서를 전송했어요',
  uncertain: '이폼사인 상태를 확인하지 못했어요. 잠시 후 다시 눌러 주세요.',
  expired: '10분이 지나 화면이 닫혔어요. 수동 전송 버튼을 다시 누르면 이어서 진행할 수 있어요.',
  composeExpired: '복구 화면의 사용 시간이 지났어요. 목록에서 작업 상태를 확인해 주세요.',
  bridge: '이폼사인 연결에 실패했어요. 잠시 후 다시 시도해 주세요.',
  composeBridge: '이폼사인 화면을 열지 못했어요. 전송 결과를 확인해 주세요.',
  checkFailed: '전송 결과를 확인하지 못했어요. 잠시 후 수동 전송을 다시 눌러 주세요.',
  pending: '전송 결과를 아직 확인하지 못했어요. 잠시 후 다시 확인해 주세요.',
};
const COMPOSE_EXPIRY_WARNING_MS = 60_000;
const BRIDGE_READY_TIMEOUT_MS = 15_000;
const MAX_TIMER_MS = 2_147_483_647;
type Verification = { status: 'checking' } | { status: 'retry'; message: string };
function openFailure(error: unknown): string {
  const status = isAxiosError(error) ? error.response?.status : undefined;
  const code = isAxiosError(error) ? error.response?.data?.code : undefined;
  if (status === 503) return COPY.uncertain;
  if (status === 401) return '로그인이 필요해요. 다시 로그인한 뒤 작업을 열어 주세요.';
  if (status === 403) return '이 작업은 관리자 권한이 필요해요. 지점 관리자에게 요청해 주세요.';
  if (code === 'RECOVERY_UNSUPPORTED') return DOCUMENT_JOB_MANUAL_RECOVERY_UNSUPPORTED;
  if (status === 410) return '복구 내용을 보관하는 기간이 지났어요. 관리자에게 확인해 주세요.';
  if (status === 409) return '다른 곳에서 처리 중이거나 작업 상태가 바뀌었어요. 목록에서 다시 확인해 주세요.';
  return '작업을 불러오지 못했어요. 창을 닫고 잠시 후 다시 열어 주세요.';
}
function notify(sent: boolean, fallback: string) {
  toast({ variant: sent ? 'success' : 'destructive', description: sent ? COPY.sent : fallback });
}

/** The editor exists only for a live reservation; result checks outlive an automatic close. */
export function useManualDocumentJobRecovery(jobId: string, onClose: () => void) {
  const { refetchSummary, refetchJobs } = useDocumentJobs();
  const callbacks = useRef({ onClose, refetchSummary, refetchJobs });
  callbacks.current = { onClose, refetchSummary, refetchJobs };
  const [nonce, setNonce] = useState<string | null>(null);
  const [composeDeadline, setComposeDeadline] = useState<string | null>(null);
  const [composeClosingSoon, setComposeClosingSoon] = useState(false);
  const [verification, setVerification] = useState<Verification | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const frameWindow = useRef<Window | null>(null);
  const frameNonce = useRef<string | null>(null);
  const initialized = useRef(false);
  const live = useRef(false);
  const current = useRef<OpenManualRecoveryResponse | null>(null);
  const opening = useRef<{ jobId: string; promise: Promise<OpenManualRecoveryResponse> } | null>(null);
  const checking = useRef<Promise<boolean> | null>(null);
  const dispose = useRef(() => {});
  const retryVerification = useRef(() => {});

  const stopFrame = useCallback((clear = true) => {
    const value = frameNonce.current, target = frameWindow.current;
    frameNonce.current = null; frameWindow.current = null; initialized.current = false;
    if (target && value) {
      try { target.postMessage(createRecoveryBridgeClose(value), window.location.origin); }
      catch { /* The removed frame may have lost its window. */ }
    }
    if (clear) setNonce(null);
  }, []);
  const close = useCallback(() => {
    dispose.current();
    stopFrame();
    setVerification(null);
    callbacks.current.onClose();
  }, [stopFrame]);
  const refresh = useCallback(() => {
    callbacks.current.refetchSummary();
    void callbacks.current.refetchJobs()?.catch(() => {});
  }, []);
  const setFrame = useCallback((node: HTMLIFrameElement | null) => {
    frame.current = node;
    if (node) frameWindow.current = node.contentWindow;
  }, []);
  const initialize = useCallback((fromReady = false) => {
    const claim = current.current, value = frameNonce.current, target = frame.current?.contentWindow;
    if (!live.current || !target || !value || initialized.current || !claim || claim.kind === 'verify_only' ||
        (claim.kind === 'compose' && !fromReady) || Date.parse(claim.claimExpiresAt) <= Date.now()) return;
    initialized.current = true;
    const init = claim.kind === 'compose'
      ? createRecoveryBridgeComposeInit(value, claim.document)
      : createRecoveryBridgeInit(value, claim.document);
    target.postMessage(init, window.location.origin);
  }, []);
  const requestVerification = useCallback((claim: OpenManualRecoveryResponse) => {
    if (!checking.current) {
      checking.current = (async () => {
        const result = verifyManualRecoveryResponseSchema.parse(await eformsignApi.verifyDocumentJobRecovery(jobId, claim.claimEpoch));
        if (!matchesManualRecoveryClaim(result, jobId, claim.claimEpoch)) throw new Error('Invalid recovery identity');
        return result.kind === 'verified';
      })();
    }
    return checking.current;
  }, [jobId]);

  useEffect(() => {
    live.current = true;
    let subscribed = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (sent: boolean, fallback: string) => {
      if (!live.current) return;
      close(); notify(sent, fallback);
      if (sent) refresh();
    };
    const expireEditable = async () => {
      close();
      try {
        callbacks.current.refetchSummary();
        const result = await callbacks.current.refetchJobs();
        if (!result?.data || result.error) throw new Error('Jobs unavailable');
        const { active, requiresAttention, recent } = result.data;
        const sent = [...active, ...requiresAttention, ...recent].some(job => job.jobId === jobId && job.status === 'completed');
        notify(sent, COPY.expired);
      } catch { notify(false, COPY.checkFailed); }
    };
    const expire = () => {
      const claim = current.current;
      if (!live.current || !claim) return;
      if (claim.kind === 'editable') { void expireEditable(); return; }
      stopFrame();
      // A check started within the lease can still confirm the send.
      if (checking.current) return;
      finish(false, COPY.composeExpired);
      refresh();
    };
    const closeAndCheckEditable = async () => {
      const claim = current.current;
      if (!live.current || claim?.kind !== 'editable') return;
      close();
      try {
        const sent = await requestVerification(claim);
        if (sent) refresh();
        notify(sent, COPY.bridge);
      } catch { notify(false, COPY.checkFailed); }
    };
    const checkDeadline = () => {
      clearTimeout(timer);
      const claim = current.current;
      if (!live.current || !claim) return;
      const remaining = Date.parse(claim.claimExpiresAt) - Date.now();
      if (remaining <= 0) { expire(); return; }
      const warningIn = remaining - COMPOSE_EXPIRY_WARNING_MS;
      if (claim.kind === 'compose' && warningIn <= 0) setComposeClosingSoon(true);
      const next = claim.kind === 'compose' && warningIn > 0 ? warningIn : remaining;
      timer = setTimeout(checkDeadline, Math.min(next, MAX_TIMER_MS));
    };
    const verifyLive = async () => {
      const claim = current.current;
      if (!live.current || !claim || checking.current) return;
      if (Date.parse(claim.claimExpiresAt) <= Date.now()) { expire(); return; }
      const showStatus = claim.kind !== 'editable';
      if (showStatus) setVerification({ status: 'checking' });
      const request = requestVerification(claim);
      try {
        const sent = await request;
        if (!subscribed || current.current !== claim) return;
        if (sent) finish(true, COPY.checkFailed);
        else if (showStatus) setVerification({ status: 'retry', message: COPY.pending });
      } catch (error) {
        if (!subscribed || current.current !== claim || !showStatus) return;
        const response = isAxiosError(error) ? error.response : undefined;
        const code = response?.data?.code;
        if (code === 'RECOVERY_STALE' || code === 'MANUAL_RECOVERY_CLAIMED' ||
            (response && [401, 403, 404, 410].includes(response.status))) {
          finish(false, openFailure(error));
          refresh();
        } else setVerification({ status: 'retry', message: COPY.pending });
      } finally {
        if (checking.current === request) checking.current = null;
        if (subscribed && current.current === claim && Date.parse(claim.claimExpiresAt) <= Date.now()) expire();
      }
    };
    const bridgeFailure = () => {
      if (!live.current || !frameNonce.current) return;
      if (current.current?.kind === 'compose') {
        clearTimeout(readyTimer);
        stopFrame();
        setVerification({ status: 'retry', message: COPY.composeBridge });
      } else void closeAndCheckEditable();
    };
    const receive = (event: MessageEvent) => {
      const value = frameNonce.current;
      if (!live.current || !value || !isRecoveryBridgeEvent(event, { source: frame.current?.contentWindow ?? null, origin: window.location.origin, nonce: value })) return;
      const claim = current.current;
      if (!claim) return;
      if (Date.parse(claim.claimExpiresAt) <= Date.now()) { expire(); return; }
      if (event.data.type === 'READY') {
        clearTimeout(readyTimer);
        try { initialize(true); } catch { bridgeFailure(); }
      } else if (event.data.type === 'CHANGED') {
        if (claim.kind === 'compose') {
          if (!initialized.current) return;
          // The SDK hint consumes the editor. The server verifies the claim.
          stopFrame();
        }
        void verifyLive();
      } else bridgeFailure();
    };
    const onPageHide = () => {
      if (current.current?.kind === 'compose') close();
    };
    const cleanup = () => {
      subscribed = false; live.current = false;
      window.removeEventListener('message', receive);
      window.removeEventListener('focus', checkDeadline);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', checkDeadline);
      clearTimeout(timer);
      clearTimeout(readyTimer);
      stopFrame(false);
    };
    dispose.current = cleanup;
    retryVerification.current = () => { void verifyLive(); };
    window.addEventListener('message', receive);
    window.addEventListener('focus', checkDeadline);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', checkDeadline);
    if (opening.current?.jobId !== jobId) {
      current.current = null; checking.current = null; setNonce(null);
      setComposeDeadline(null);
      setComposeClosingSoon(false);
      setVerification(null);
      opening.current = { jobId, promise: eformsignApi.openDocumentJobRecovery(jobId) };
    }
    void opening.current.promise.then(data => {
      if (!subscribed || !live.current) return;
      const claim = openManualRecoveryResponseSchema.parse(data);
      if (!matchesManualRecoveryClaim(claim, jobId)) throw new Error('Invalid recovery identity');
      current.current = claim;
      checkDeadline();
      if (!subscribed) return;
      if (claim.kind === 'verify_only') { void verifyLive(); return; }
      if (claim.kind === 'compose') {
        setComposeDeadline(claim.claimExpiresAt);
        readyTimer = setTimeout(bridgeFailure, BRIDGE_READY_TIMEOUT_MS);
      }
      const value = createRecoveryBridgeNonce();
      frameNonce.current = value;
      setNonce(value);
    }).catch(error => { if (subscribed && live.current) finish(false, openFailure(error)); });
    return cleanup;
  }, [jobId, close, initialize, refresh, requestVerification, stopFrame]);

  return {
    nonce, setFrame, composeDeadline, composeClosingSoon, verification,
    onLoad: () => { initialize(); },
    verify: () => retryVerification.current(),
    close: () => {
      const shouldRefresh = live.current && current.current?.kind !== 'editable';
      close();
      if (shouldRefresh) refresh();
    },
  };
}
