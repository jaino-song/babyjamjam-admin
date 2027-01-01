"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeApiError } from "@babyjamjam/shared";
import { formatIsoDateInput } from "@babyjamjam/shared/utils/date-input";
import {
    isRealIsoDate,
    resolveFieldMessage,
    withObjectParticle,
    type FieldMessage,
} from "@babyjamjam/shared/utils/field-validation-message";

import { Button } from "@/components/ui/button";

type Status = {
    ok: true;
    state: "pending" | "verified";
    branchName: string;
    expiresAt: string;
    remainingAttempts: number;
    lockedUntil: string | null;
};

type Screen =
    | { kind: "loading" }
    | { kind: "verify"; branchName: string; remainingAttempts: number; error: string | null }
    | { kind: "locked"; branchName: string; lockedUntil: string }
    | { kind: "expired" }
    | { kind: "invalid" }
    | { kind: "image"; branchName: string; clientName: string | null };

type BirthdayRejection = { kind: "mismatch"; remaining: number } | { kind: "format" };
type BirthdaySlotMessage = { tone: "hint" | "error"; text: string };

const BIRTHDAY_LABEL = "산모님 생년월일";
const BIRTHDAY_INPUT_ID = "receipt-birthday";
const BIRTHDAY_FORMAT_ERROR = "YYYY-MM-DD로 입력해 주세요";
const BIRTHDAY_LOCK_GUIDANCE = "5회 틀리면 30분간 잠겨요";

function birthdayMessageText(message: FieldMessage): string {
    switch (message.code) {
        case "required":
            return `${withObjectParticle(BIRTHDAY_LABEL)} 입력해 주세요`;
        case "date-format-hint":
            return "YYYY-MM-DD 형식";
        case "date-invalid":
            return "존재하지 않는 날짜예요";
        default:
            return BIRTHDAY_FORMAT_ERROR;
    }
}

const BRANCH_FALLBACK = "인천 아이미래로";
const FOOTER = "이 링크는 발송일로부터 30일간 유효합니다.";
const MAX_ATTEMPTS = 5;
const MIN_LOCK_REFRESH_DELAY_MS = 1_000;
const INITIAL_CLOCK_SKEW_REFRESH_DELAY_MS = 10_000;
const MAX_CLOCK_SKEW_REFRESH_DELAY_MS = 5 * 60 * 1000;
const MAX_LOCK_REFRESH_DELAY_MS = 30 * 60 * 1000;

function formatLockedUntil(iso: string): string {
    const date = new Date(iso);
    return `${date.getHours()}시 ${String(date.getMinutes()).padStart(2, "0")}분`;
}

// EM v1.0 client policy: a registered problem body resolves through the
// shared contract; the locally authored public-screen copy stays as the
// fallback. HTTP status still drives the screen state — never the body text.
function verifyFailureCopy(status: number, body: unknown, fallback: string): string {
    const normalized = normalizeApiError(
        { response: { status, data: body } },
        { locale: "ko-KR", operation: "mutation" },
    );
    return normalized.verified ? normalized.message : fallback;
}

function getNextImageRetryParam(currentParam: string): string {
    const currentAttempt = Number(new URLSearchParams(currentParam.slice(1)).get("r") ?? 0);
    return `?r=${Number.isFinite(currentAttempt) ? currentAttempt + 1 : 1}`;
}

export interface ReceiptLinkScreenProps {
    token: string;
}

export function ReceiptLinkScreen({ token }: ReceiptLinkScreenProps) {
    const api = useCallback((path: string) => `/api/receipt/${encodeURIComponent(token)}${path}`, [token]);

    const [screen, setScreen] = useState<Screen>({ kind: "loading" });
    const [birthday, setBirthday] = useState("");
    const [birthdayFocused, setBirthdayFocused] = useState(false);
    const [birthdayTouched, setBirthdayTouched] = useState(false);
    const [birthdaySubmitted, setBirthdaySubmitted] = useState(false);
    const [rejection, setRejection] = useState<BirthdayRejection | null>(null);
    const hadBirthdayValue = useRef(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isImageLoaded, setIsImageLoaded] = useState(false);
    const [isImageError, setIsImageError] = useState(false);
    const lockedUntil = screen.kind === "locked" ? screen.lockedUntil : null;
    // Cache-busting suffix for the receipt <img> src. The retry guard is reset by the
    // explicit error-state action so each user retry gets one transient retry of its own.
    const [imageRetryParam, setImageRetryParam] = useState("");
    const [hasRetriedImage, setHasRetriedImage] = useState(false);

    // True while this component instance is mounted. Every async transition below checks
    // this after each await before calling setState, so a fetch that resolves after
    // unmount (route change, fast test teardown) never touches state on a dead component.
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    // Shared by the mount effect below and handleImageError's 401 branch: a stale/cleared
    // access cookie surfaces on /status too, so re-running the same check re-renders the
    // right screen (verify/expired/locked/invalid).
    const loadStatus = useCallback(async () => {
        try {
            const response = await fetch(api("/status"), { cache: "no-store" });
            if (!mountedRef.current) return;
            if (response.status === 410) return setScreen({ kind: "expired" });
            if (!response.ok) return setScreen({ kind: "invalid" });
            const status = (await response.json()) as Status;
            if (!mountedRef.current) return;
            const branchName = status.branchName || BRANCH_FALLBACK;
            if (status.lockedUntil) {
                setScreen({ kind: "locked", branchName, lockedUntil: status.lockedUntil });
                return status.lockedUntil;
            }
            if (status.state === "verified") {
                const accessResponse = await fetch(api("/access"), { cache: "no-store" });
                if (!mountedRef.current) return;
                if (accessResponse.ok) {
                    setIsImageLoaded(false);
                    setIsImageError(false);
                    setHasRetriedImage(false);
                    setImageRetryParam("");
                    setScreen({ kind: "image", branchName, clientName: null });
                    return;
                }
                if (accessResponse.status === 401) {
                    setScreen({ kind: "verify", branchName, remainingAttempts: status.remainingAttempts, error: null });
                    return;
                }
                if (accessResponse.status === 410) {
                    setScreen({ kind: "expired" });
                    return;
                }
                setScreen({ kind: "invalid" });
                return;
            }
            setScreen({ kind: "verify", branchName, remainingAttempts: status.remainingAttempts, error: null });
        } catch {
            if (!mountedRef.current) return;
            setScreen({ kind: "invalid" });
        }
    }, [api]);

    useEffect(() => {
        void loadStatus();
    }, [loadStatus]);

    useEffect(() => {
        if (!lockedUntil) return;

        let isCancelled = false;
        let timeout: number | undefined;
        let clockSkewRefreshDelayMs = INITIAL_CLOCK_SKEW_REFRESH_DELAY_MS;

        const scheduleRefresh = (authoritativeLockedUntil: string) => {
            const remainingLockMs = new Date(authoritativeLockedUntil).getTime() - Date.now();
            const hasFutureDeadline = Number.isFinite(remainingLockMs) && remainingLockMs > 0;
            const refreshDelay = hasFutureDeadline
                ? Math.min(MAX_LOCK_REFRESH_DELAY_MS, Math.max(MIN_LOCK_REFRESH_DELAY_MS, remainingLockMs))
                : clockSkewRefreshDelayMs;

            if (hasFutureDeadline) {
                clockSkewRefreshDelayMs = INITIAL_CLOCK_SKEW_REFRESH_DELAY_MS;
            } else {
                clockSkewRefreshDelayMs = Math.min(
                    MAX_CLOCK_SKEW_REFRESH_DELAY_MS,
                    clockSkewRefreshDelayMs * 2,
                );
            }

            timeout = window.setTimeout(async () => {
                const nextLockedUntil = await loadStatus();
                if (!isCancelled && nextLockedUntil) scheduleRefresh(nextLockedUntil);
            }, refreshDelay);
        };

        scheduleRefresh(lockedUntil);

        return () => {
            isCancelled = true;
            if (timeout !== undefined) window.clearTimeout(timeout);
        };
    }, [loadStatus, lockedUntil]);

    // The <img>'s error event carries no status code, and /status doesn't consult the
    // access cookie (it's public/unauthenticated) — so it can't tell a revoked link apart
    // from a transient 5xx on an otherwise-healthy session. Probe the image endpoint
    // itself instead: 401 means the access cookie is stale/absent (re-challenge, same as
    // any other 401 elsewhere on this page); 410 means the link expired; anything else
    // (5xx, a thrown network error) is treated as transient — stay on the image screen and
    // retry the <img> exactly once via a cache-busting query param. A second error (e.g. the
    // retried load also failing) enters a recoverable error state instead of leaving the
    // image frame busy forever. The explicit retry action resets this one-shot guard.
    const handleImageError = useCallback(async () => {
        if (screen.kind !== "image") return;
        setIsImageLoaded(false);
        if (hasRetriedImage) {
            setIsImageError(true);
            return;
        }
        try {
            // Probe the bare image path before retrying so a stale access cookie or expired link
            // can still transition to the existing verification/expiry screens (M2).
            const response = await fetch(api("/image"));
            if (!mountedRef.current) return;
            if (response.status === 401) {
                void loadStatus();
                return;
            }
            if (response.status === 410) {
                setScreen({ kind: "expired" });
                return;
            }
            setHasRetriedImage(true);
            setImageRetryParam(getNextImageRetryParam);
        } catch {
            if (!mountedRef.current) return;
            setHasRetriedImage(true);
            setImageRetryParam(getNextImageRetryParam);
        }
    }, [api, hasRetriedImage, loadStatus, screen.kind]);

    const retryImage = useCallback(() => {
        if (screen.kind !== "image") return;
        setIsImageError(false);
        setIsImageLoaded(false);
        setHasRetriedImage(false);
        setImageRetryParam(getNextImageRetryParam);
    }, [screen.kind]);

    const submit = async () => {
        if (screen.kind !== "verify" || isSubmitting) return;
        setBirthdaySubmitted(true);
        if (!isRealIsoDate(birthday)) {
            // The birthday slot shows what is wrong; drop any stale server message.
            setScreen({ ...screen, error: null });
            document.getElementById(BIRTHDAY_INPUT_ID)?.focus();
            return;
        }
        setRejection(null);
        setIsSubmitting(true);
        try {
            const response = await fetch(api("/verify"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ birthday }),
            });
            if (!mountedRef.current) return;
            const body = (await response.json().catch(() => ({}))) as {
                clientName?: string;
                reason?: string;
                remainingAttempts?: number;
                lockedUntil?: string;
            };
            if (!mountedRef.current) return;
            if (response.ok) {
                setIsImageLoaded(false);
                setIsImageError(false);
                setHasRetriedImage(false);
                setImageRetryParam("");
                setScreen({ kind: "image", branchName: screen.branchName, clientName: body.clientName || null });
                return;
            }
            if (response.status === 423 && body.lockedUntil) {
                setScreen({ kind: "locked", branchName: screen.branchName, lockedUntil: body.lockedUntil });
                return;
            }
            if (response.status === 410) return setScreen({ kind: "expired" });
            if (response.status === 401) {
                const remaining = body.remainingAttempts ?? Math.max(0, screen.remainingAttempts - 1);
                setRejection({ kind: "mismatch", remaining });
                setScreen({
                    kind: "verify",
                    branchName: screen.branchName,
                    remainingAttempts: remaining,
                    error: null,
                });
                return;
            }
            // A 400 always carries { reason: "invalid_format" } here — the BFF
            // normalizes a bare validation-pipe 400 to that shape too.
            if (response.status === 400) {
                setRejection({ kind: "format" });
                setScreen({ ...screen, error: null });
                return;
            }
            setScreen({ ...screen, error: verifyFailureCopy(response.status, body, "확인 중 문제가 생겼습니다. 잠시 후 다시 시도해 주세요.") });
        } catch {
            if (!mountedRef.current) return;
            setScreen({ ...screen, error: "네트워크 연결을 확인해 주세요." });
        } finally {
            if (mountedRef.current) setIsSubmitting(false);
        }
    };

    if (birthday !== "") hadBirthdayValue.current = true;
    const birthdayResolved = resolveFieldMessage(
        "date",
        { value: birthday, hadValue: hadBirthdayValue.current, touched: birthdayTouched, focused: birthdayFocused },
        { required: true, submitted: birthdaySubmitted },
    );
    // A local format problem wins; otherwise show what the server answered for the typed value.
    let birthdayMessage: BirthdaySlotMessage | null = birthdayResolved
        ? { tone: birthdayResolved.tone === "hint" ? "hint" : "error", text: birthdayMessageText(birthdayResolved) }
        : null;
    if (!birthdayMessage && rejection) {
        birthdayMessage = {
            tone: "error",
            text: rejection.kind === "mismatch" ? `일치하지 않아요 · 남은 ${rejection.remaining}회` : BIRTHDAY_FORMAT_ERROR,
        };
    }
    // Once an attempt has been used (or the check is locked) the lock rule is always
    // on hand in the same slot; any hint or error replaces it and it returns after.
    const lockRuleVisible = screen.kind === "locked"
        || (screen.kind === "verify" && screen.remainingAttempts < MAX_ATTEMPTS);
    // After a failed attempt the guidance keeps both facts in view: how many tries
    // are left and what happens when they run out.
    const lockGuidance = screen.kind === "verify"
        ? `남은 ${screen.remainingAttempts}회 · 틀리면 30분 잠겨요`
        : BIRTHDAY_LOCK_GUIDANCE;
    const birthdaySlot: BirthdaySlotMessage | null = birthdayMessage
        ?? (lockRuleVisible ? { tone: "hint", text: lockGuidance } : null);
    const birthdaySlotId = "receipt-birthday-helper";

    const stepNumber = screen.kind === "image" ? "2단계" : "1단계";
    const stepTitle = screen.kind === "image" ? "영수증 저장" : "본인 확인";
    const progress = screen.kind === "image" ? 100 : 50;
    const showWorkflowProgress = screen.kind !== "expired" && screen.kind !== "invalid";
    const branchName = "branchName" in screen ? screen.branchName : BRANCH_FALLBACK;
    const receiptOwnerLabel = screen.kind === "image" && screen.clientName ? `${screen.clientName} 산모님` : "산모님";

    return (
        <div
            className="srec"
            data-component="mobile_receipt_public-page"
            data-slot="srec"
            data-source-component="ReceiptLinkScreen"
        >
            <div className="top" data-component="mobile_receipt_public-page_top-bar" data-slot="top">
                <h1>본인부담금 영수증</h1>
                <div
                    className="top-meta"
                    data-component="mobile_receipt_public-page_top-bar_meta"
                    data-slot="top-meta"
                >
                    <div
                        className="org"
                        data-component="mobile_receipt_public-page_top-bar_meta_provider-name"
                    >
                        {branchName}
                    </div>
                    {showWorkflowProgress ? (
                        <div
                            className="crumbs"
                            data-component="mobile_receipt_public-page_top-bar_meta_crumbs"
                            data-slot="crumbs"
                        >
                            {stepNumber} · <b>{stepTitle}</b>
                        </div>
                    ) : null}
                </div>
                {showWorkflowProgress ? (
                    <div
                        className="bar"
                        data-component="mobile_receipt_public-page_top-bar_progress"
                        data-slot="bar"
                        aria-hidden="true"
                    >
                        <i style={{ width: `${progress}%` }} />
                    </div>
                ) : null}
            </div>

            <div className="body" data-component="mobile_receipt_public-page_body" data-slot="body">
                {screen.kind === "loading" ? (
                    <p className="muted" data-slot="muted">
                        확인 중입니다…
                    </p>
                ) : null}

                {screen.kind === "verify" || screen.kind === "locked" ? (
                    <section data-component="mobile_receipt_public-page_body_verify">
                        <h2
                            className="step-title"
                            data-component="mobile_receipt_public-page_body_verify_title"
                            data-slot="step-title"
                        >
                            산모님 본인 확인
                        </h2>
                        {screen.kind === "verify" && screen.error ? (
                            <p className="err" data-slot="err" role="alert">
                                {screen.error}
                            </p>
                        ) : null}
                        {screen.kind === "locked" ? (
                            <p className="err" data-slot="err" role="alert">
                                5회 연속 틀려 {formatLockedUntil(screen.lockedUntil)}까지 확인이 잠겼습니다.
                            </p>
                        ) : null}
                        <div
                            className="lab-row"
                            data-component="mobile_receipt_public-page_body_verify_birthday-label-row"
                            data-slot="lab-row"
                        >
                            <label
                                className="lab"
                                data-component="mobile_receipt_public-page_body_verify_birthday-label"
                                data-slot="lab"
                                htmlFor={BIRTHDAY_INPUT_ID}
                            >
                                {BIRTHDAY_LABEL}
                            </label>
                            <span
                                id={birthdaySlotId}
                                className={`lab-msg${birthdaySlot ? ` ${birthdaySlot.tone}` : ""}`}
                                data-component="mobile_receipt_public-page_body_verify_birthday-input_helper"
                                data-slot="lab-msg"
                                aria-live="polite"
                                title={birthdaySlot?.text}
                            >
                                {birthdaySlot?.text}
                            </span>
                        </div>
                        <input
                            id={BIRTHDAY_INPUT_ID}
                            className="in"
                            data-component="mobile_receipt_public-page_body_verify_birthday-input"
                            data-slot="in"
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder="1994-03-15"
                            maxLength={10}
                            value={birthday}
                            aria-invalid={birthdayMessage?.tone === "error" ? "true" : undefined}
                            aria-describedby={birthdaySlotId}
                            disabled={screen.kind === "locked" || isSubmitting}
                            onFocus={() => setBirthdayFocused(true)}
                            onBlur={() => {
                                setBirthdayFocused(false);
                                if (birthday !== "") setBirthdayTouched(true);
                            }}
                            onChange={(event) => {
                                setBirthday(formatIsoDateInput(event.target.value));
                                setRejection(null);
                            }}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") void submit();
                            }}
                        />
                        <button
                            type="button"
                            className="btn primary"
                            data-component="mobile_receipt_public-page_body_verify_submit"
                            data-slot="btn"
                            disabled={screen.kind === "locked" || isSubmitting}
                            onClick={() => void submit()}
                        >
                            {screen.kind === "verify" && screen.remainingAttempts < MAX_ATTEMPTS
                                ? "다시 확인하기"
                                : "확인하기"}
                        </button>
                    </section>
                ) : null}

                {screen.kind === "image" ? (
                    <section className="rcpt-card" data-component="mobile_receipt_public-page_body_image">
                        <div
                            className="rcpt-img-frame"
                            data-component="mobile_receipt_public-page_body_image_frame"
                            data-slot="image-frame"
                            aria-busy={!isImageLoaded && !isImageError}
                        >
                            {isImageError ? (
                                <div
                                    className="rcpt-img-error"
                                    data-component="mobile_receipt_public-page_body_image_frame_error"
                                    data-slot="image-error"
                                    role="alert"
                                >
                                    <p>영수증 이미지를 불러오지 못했습니다.</p>
                                    <p className="rcpt-img-error-desc">잠시 후 다시 시도해 주세요.</p>
                                    <Button
                                        className="rcpt-btn rcpt-img-retry"
                                        data-component="mobile_receipt_public-page_body_image_frame_error_retry"
                                        onClick={retryImage}
                                        type="button"
                                        variant="v3-soft"
                                    >
                                        다시 시도
                                    </Button>
                                </div>
                            ) : null}
                            {!isImageLoaded && !isImageError ? (
                                <div
                                    className="rcpt-img-loading"
                                    data-component="mobile_receipt_public-page_body_image_frame_loading"
                                    data-slot="image-loading"
                                    role="status"
                                    aria-label="영수증 이미지를 불러오는 중"
                                >
                                    <span className="rcpt-spinner" aria-hidden="true" />
                                </div>
                            ) : null}
                            <Image
                                className={`rcpt-img${isImageLoaded ? " is-loaded" : ""}`}
                                src={`${api("/image")}${imageRetryParam}`}
                                alt={`${receiptOwnerLabel} 본인부담금 영수증`}
                                fill
                                unoptimized
                                loading="eager"
                                // Capture-phase handlers keep the native <img> contract: next/image's own onLoad waits
                                // for decode(), and supplying onError makes it re-assign src (turning it absolute and
                                // re-requesting the receipt image).
                                onLoadCapture={() => {
                                    setIsImageLoaded(true);
                                    setIsImageError(false);
                                }}
                                onErrorCapture={() => void handleImageError()}
                            />
                        </div>
                        <a
                            className="rcpt-btn rcpt-btn-icon"
                            href={api("/image?download=1")}
                            download
                            data-component="mobile_receipt_public-page_body_image_save"
                        >
                            <DownloadIcon />
                            이미지 저장
                        </a>
                    </section>
                ) : null}

                {screen.kind === "expired" ? (
                    <section className="rcpt-card" data-component="mobile_receipt_public-page_body_expired">
                        <ClockIcon />
                        <h2>링크 유효기간이 지났습니다</h2>
                        <p className="rcpt-desc">
                            영수증 링크는 발송일로부터 30일까지 열어보실 수 있습니다. 영수증이 다시 필요하시면 인천
                            아이미래로에 연락 주세요.
                        </p>
                    </section>
                ) : null}

                {screen.kind === "invalid" ? (
                    <section className="rcpt-card" data-component="mobile_receipt_public-page_body_invalid">
                        <h2>사용할 수 없는 링크입니다</h2>
                        <p className="rcpt-desc">
                            문자에 있는 링크를 다시 눌러 주세요. 계속 열리지 않으면 인천 아이미래로에 연락 주세요.
                        </p>
                    </section>
                ) : null}

                <footer className="rcpt-foot">{FOOTER}</footer>
            </div>

            <Styles />
        </div>
    );
}

function ClockIcon() {
    return (
        <svg className="rcpt-icon rcpt-icon-clock" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8" />
            <path d="M12 7v5l3.5 2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function DownloadIcon() {
    return (
        <svg className="rcpt-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
                d="M12 4v10m0 0-3.5-3.5M12 14l3.5-3.5M5 18h14"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

function Styles() {
    return (
        <style>{`
.srec .rcpt-card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:20px}
.srec .rcpt-card h2{margin:0 0 8px;font-size:18px;font-weight:800}
.srec .rcpt-desc{margin:0 0 16px;color:var(--muted)}
.srec .rcpt-card .rcpt-btn{display:block;width:100%;margin-top:16px;border:0;border-radius:12px;padding:14px 16px;background:var(--primary);color:#fff;font-size:15px;font-weight:700;text-align:center;text-decoration:none}
.srec .in[aria-invalid="true"]{border-color:#9f234c}
.srec .rcpt-card .rcpt-btn-icon{display:flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap}
.srec .rcpt-icon{width:18px;height:18px;flex-shrink:0}
.srec .rcpt-icon-clock{width:28px;height:28px;color:var(--muted);margin-bottom:8px}
.srec .rcpt-img-frame{position:relative;width:100%;min-width:100%;min-height:min(568px,calc((100vw - 76px)*297/210));aspect-ratio:210/297;margin-top:12px;overflow:hidden;border:1px solid var(--line);border-radius:12px;background:#f7f8fa}
.srec .rcpt-img-loading{position:absolute;inset:0;z-index:1;display:grid;place-items:center}
.srec .rcpt-img-error{position:absolute;inset:0;z-index:2;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;background:#f7f8fa}
.srec .rcpt-img-error p{margin:0;color:var(--ink);font-size:15px;font-weight:700}
.srec .rcpt-img-error .rcpt-img-error-desc{margin-top:6px;color:var(--muted);font-size:13px;font-weight:400}
.srec .rcpt-img-error .rcpt-img-retry{width:auto;margin-top:14px}
.srec .rcpt-spinner{width:30px;height:30px;border:3px solid #d7deea;border-top-color:var(--primary);border-radius:50%;animation:rcpt-spin .8s linear infinite}
.srec .rcpt-img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain;opacity:0}
.srec .rcpt-img.is-loaded{opacity:1}
.srec .rcpt-foot{margin-top:24px;color:var(--muted);font-size:12px;text-align:center}
@keyframes rcpt-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.srec .rcpt-spinner{animation:none}}
`}</style>
    );
}
