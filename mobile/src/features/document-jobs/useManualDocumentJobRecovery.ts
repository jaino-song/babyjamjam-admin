"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { OpenManualRecoveryResponse } from "@/lib/eformsign/manual-recovery-contract";
import {
  createRecoveryBridgeClose, createRecoveryBridgeComposeInit, createRecoveryBridgeInit,
  createRecoveryBridgeNonce, isRecoveryBridgeEvent,
} from "@/lib/eformsign/recovery-bridge";
import { DocumentJobRequestError, documentJobsService, isDocumentJobsBranchCurrent } from "@/services/document-jobs";

import { describeJobError } from "./document-job-display";

const BRIDGE_READY_TIMEOUT_MS = 15_000;
const COMPOSE_EXPIRY_WARNING_MS = 60_000;
const MAX_TIMER_MS = 2_147_483_647;
const CHECK_FAILED = "전송 결과를 확인하지 못했어요. 다시 확인해 주세요.";
const EXPIRED = "복구 화면의 사용 시간이 지났어요. 목록에서 작업 상태를 확인해 주세요.";
const BRIDGE_FAILED = "이폼사인 화면을 열지 못했어요. 전송 결과를 확인해 주세요.";

interface RecoverySession {
  abort: AbortController;
  claim?: OpenManualRecoveryResponse;
  nonce?: string;
  target?: Window;
  initialized?: boolean;
  checking?: boolean;
  checkAgain?: boolean;
  readyTimer?: ReturnType<typeof setTimeout>;
  expiryTimer?: ReturnType<typeof setTimeout>;
}

export function useManualDocumentJobRecovery(
  branchId: string, jobId: string, onVerified: () => void, onRefresh: () => void,
) {
  const session = useRef<RecoverySession | null>(null);
  const [nonce, setNonce] = useState<string | null>(null);
  const [composeDeadline, setComposeDeadline] = useState<string | null>(null);
  const [composeClosingSoon, setComposeClosingSoon] = useState(false);
  const [status, setStatus] = useState<"idle" | "opening" | "ready" | "checking">("idle");
  const [canCheck, setCanCheck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const callbacks = useRef({ onVerified, onRefresh });

  useLayoutEffect(() => { callbacks.current = { onVerified, onRefresh }; }, [onVerified, onRefresh]);

  function stopFrame(attempt: RecoverySession) {
    clearTimeout(attempt.readyTimer);
    const { target, nonce } = attempt;
    attempt.nonce = undefined;
    attempt.target = undefined;
    if (target && nonce) {
      try { target.postMessage(createRecoveryBridgeClose(nonce), window.location.origin); }
      catch { /* The removed iframe may already have lost its window. */ }
    }
  }

  const dispose = useCallback(() => {
    const attempt = session.current;
    session.current = null;
    if (attempt) {
      stopFrame(attempt);
      clearTimeout(attempt.expiryTimer);
      attempt.abort.abort();
    }
  }, []);

  const terminate = useCallback((message: string | null) => {
    dispose();
    setNonce(null);
    setComposeDeadline(null);
    setComposeClosingSoon(false);
    setStatus("idle");
    setCanCheck(false);
    setError(message);
  }, [dispose]);

  const isCurrent = useCallback((attempt: RecoverySession) => {
    if (session.current !== attempt) return false;
    if (isDocumentJobsBranchCurrent(branchId)) return true;
    terminate(null);
    callbacks.current.onRefresh();
    return false;
  }, [branchId, terminate]);

  const expire = useCallback((attempt: RecoverySession) => {
    if (!isCurrent(attempt)) return;
    stopFrame(attempt);
    setNonce(null);
    setCanCheck(false);
    setError(EXPIRED);
    if (!attempt.checking) {
      terminate(EXPIRED);
      callbacks.current.onRefresh();
    }
  }, [isCurrent, terminate]);

  const verify = useCallback(async (attempt: RecoverySession) => {
    const { claim } = attempt;
    if (!claim || !isCurrent(attempt) || attempt.checking) return;
    const hasExpired = () => Date.parse(claim.claimExpiresAt) <= Date.now();
    if (hasExpired()) { expire(attempt); return; }
    attempt.checking = true;
    setStatus("checking");
    setError(null);
    try {
      do {
        attempt.checkAgain = false;
        const result = await documentJobsService.verify(branchId, jobId, claim.claimEpoch, attempt.abort.signal);
        if (!isCurrent(attempt)) return;
        if (result.kind === "verified") {
          terminate(null);
          callbacks.current.onVerified();
          return;
        }
      } while (attempt.checkAgain && !hasExpired());
      setError(CHECK_FAILED);
    } catch (error) {
      if (!isCurrent(attempt)) return;
      const message = describeJobError(error, CHECK_FAILED);
      if (error instanceof DocumentJobRequestError
        && (error.code === "RECOVERY_STALE" || error.code === "MANUAL_RECOVERY_CLAIMED"
          || [403, 404, 410].includes(error.status))) {
        terminate(message);
        callbacks.current.onRefresh();
      } else setError(message);
    } finally {
      attempt.checking = false;
      if (session.current === attempt) {
        if (hasExpired()) expire(attempt);
        else {
          setCanCheck(true);
          setStatus("ready");
        }
      }
    }
  }, [branchId, expire, isCurrent, jobId, terminate]);

  const bridgeFailure = useCallback((attempt: RecoverySession) => {
    if (!isCurrent(attempt) || !attempt.nonce) return;
    stopFrame(attempt);
    setNonce(null);
    setError(BRIDGE_FAILED);
    setCanCheck(true);
  }, [isCurrent]);

  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      const attempt = session.current;
      if (!attempt?.nonce || !isCurrent(attempt)) return;
      const { claim, nonce, target } = attempt;
      if (!target || !claim || claim.kind === "verify_only"
        || !isRecoveryBridgeEvent(event, { source: target, origin: window.location.origin, nonce })) return;
      if (Date.parse(claim.claimExpiresAt) <= Date.now()) { expire(attempt); return; }
      if (event.data.type === "READY") {
        if (attempt.initialized) return;
        attempt.initialized = true;
        clearTimeout(attempt.readyTimer);
        try {
          const init = claim.kind === "compose"
            ? createRecoveryBridgeComposeInit(nonce, claim.document)
            : createRecoveryBridgeInit(nonce, claim.document);
          target.postMessage(init, window.location.origin);
        } catch {
          bridgeFailure(attempt);
        }
      } else if (attempt.initialized && event.data.type === "CHANGED") {
        if (claim.kind === "compose") {
          // The provider hint consumes this editor. Only the server can confirm sending.
          stopFrame(attempt);
          setNonce(null);
          void verify(attempt);
        } else if (attempt.checking) attempt.checkAgain = true;
        else void verify(attempt);
      } else if (event.data.type === "ERROR") bridgeFailure(attempt);
    };
    const checkContext = () => {
      const attempt = session.current;
      if (!attempt || !isCurrent(attempt) || !attempt.claim) return;
      const remaining = Date.parse(attempt.claim.claimExpiresAt) - Date.now();
      if (remaining <= 0) expire(attempt);
      else if (attempt.claim.kind === "compose" && remaining <= COMPOSE_EXPIRY_WARNING_MS) setComposeClosingSoon(true);
    };
    const onPageHide = () => terminate(null);
    window.addEventListener("message", receive);
    window.addEventListener("focus", checkContext);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", checkContext);
    return () => {
      window.removeEventListener("message", receive);
      window.removeEventListener("focus", checkContext);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", checkContext);
      dispose();
    };
  }, [bridgeFailure, dispose, expire, isCurrent, terminate, verify]);

  const open = async () => {
    if (session.current || !isDocumentJobsBranchCurrent(branchId)) return;
    const attempt: RecoverySession = { abort: new AbortController() };
    session.current = attempt;
    setStatus("opening");
    setError(null);
    try {
      const claim = await documentJobsService.open(branchId, jobId, attempt.abort.signal);
      if (!isCurrent(attempt)) return;
      attempt.claim = claim;
      const scheduleExpiry = () => {
        const remaining = Date.parse(claim.claimExpiresAt) - Date.now();
        if (remaining <= 0) { expire(attempt); return; }
        const warningIn = remaining - COMPOSE_EXPIRY_WARNING_MS;
        if (claim.kind === "compose" && warningIn <= 0) setComposeClosingSoon(true);
        const next = claim.kind === "compose" && warningIn > 0 ? warningIn : remaining;
        attempt.expiryTimer = setTimeout(scheduleExpiry, Math.min(next, MAX_TIMER_MS));
      };
      scheduleExpiry();
      if (session.current !== attempt) return;
      if (claim.kind === "verify_only") {
        await verify(attempt);
        return;
      }
      attempt.nonce = createRecoveryBridgeNonce();
      if (claim.kind === "compose") setComposeDeadline(claim.claimExpiresAt);
      setNonce(attempt.nonce);
      setStatus("ready");
      attempt.readyTimer = setTimeout(() => bridgeFailure(attempt), BRIDGE_READY_TIMEOUT_MS);
    } catch (error) {
      if (!isCurrent(attempt)) return;
      terminate(describeJobError(error, "수동 전송을 열지 못했어요. 잠시 후 다시 시도해 주세요."));
      callbacks.current.onRefresh();
    }
  };

  const bindFrame = useCallback((node: HTMLIFrameElement | null) => {
    const attempt = session.current;
    if (attempt?.nonce) attempt.target = node?.contentWindow ?? undefined;
  }, []);

  return {
    nonce, status, error, canCheck, composeDeadline, composeClosingSoon, bindFrame, open,
    verify: () => { if (session.current) void verify(session.current); },
    close: () => { terminate(null); callbacks.current.onRefresh(); },
  };
}
