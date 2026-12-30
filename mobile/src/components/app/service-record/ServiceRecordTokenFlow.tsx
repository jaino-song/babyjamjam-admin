"use client";

import { normalizeApiError, type NormalizedApiError } from "@babyjamjam/shared";
import { isServiceRecordBundleToken } from "@babyjamjam/shared/message/service-record-links";
import type { ServiceRecordLinkCasesResponse, ServiceRecordLinkCaseSummary } from "@babyjamjam/shared/types/service-record";
import { Check } from "lucide-react";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
    DAY_PAGES,
    DEFAULT_DAILY_ANSWERS,
    formatMonthDayKo,
} from "@babyjamjam/service-record-ui";
import { SERVICE_RECORD_HEADER_KEYS } from "@babyjamjam/shared/utils/service-record-input";
import type { HolidayYearPayload } from "@babyjamjam/shared/utils/holiday-calendar";
import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import { NotificationOneButtonModal } from "@/components/app/ui/NotificationOneButtonModal";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ToastAction } from "@/components/ui/toaster";
import { toast } from "@/hooks/use-toast";
import { MobileServiceRecordWizard } from "@/components/app/service-record/ServiceRecordWizard";
import { sessionInsertionHeaders } from "@/lib/service-records/insertion-marker";
import { MissingSessionSheet } from "./screen/MissingSessionSheet";
import { holidayLabel, missingSessionCommit, missingSessionPlan, type MissingSessionMode, type MissingSessionPlan } from "./missing-session";
import { GAP_ROOM, ORDER_AFTER, ORDER_BEFORE, ServiceDateSheet } from "@/components/app/service-record/screen/ServiceDateSheet";
import { ServiceRecordCalendarBanner } from "@/components/app/service-record/ServiceRecordCalendarBanner";
import { ServiceRecordTerminationBanner } from "@/components/app/service-record/ServiceRecordTerminationBanner";
import { useTokenBusinessDayCalendar } from "@/hooks/useTokenBusinessDayCalendar";
import { caregiverBundleBabyLabel, verifiedServiceRecordBabyLabel } from "@/lib/service-records/baby-display";
import {
    bundleCasesSchema, caregiverHeaders, getCaseContinuation, isCaseComplete, isCaseRequest, pickBundleCase,
    sameAssignment, type CaseContinuation,
} from "@/lib/service-records/caregiver-bundle";
import {
    bundleDraftPrefix, caseDraftKey, readLastCase, rememberLastCase, sanitizeBundleDraft, sanitizeBundleHeader,
} from "@/lib/service-records/caregiver-bundle-drafts";
import {
    serviceRecordCalendarYears,
    normalizeServiceRecordLinkToken,
    type ServiceRecordLinkInvalidReason,
} from "@/lib/service-records/page-helpers";
import {
    getReadRetryDelay,
    isTransientReadStatus,
    MAX_READ_RETRIES,
    READ_ATTEMPT_TIMEOUT_MS,
} from "@/lib/service-records/transient-read";
import {
    captureServiceRecordError,
    captureServiceRecordResponseError,
    captureServiceRecordUnreadableBody,
    getServiceRecordOperation,
} from "@/lib/observability/capture-service-record-error";

import { CaregiverBabyTabs } from "./CaregiverBabyTabs";
import bundleStyles from "./CaregiverCompletion.module.css";

import {
    changedDraftFields, hasDraftConflict, markerOf, matchesSavedSubmission, recordIdentity, requestWithDeadline,
    sameCase, sameRow, sameSignedDraftRecord, sameSlot, sameValue, sameVersion, sessionTarget, writeHeaders,
    type InsertionMarker, type SessionTarget, type SubmissionBody, type TokenServiceRecordContext, type TokenSession,
} from "./token-session-write";

const WIZARD = "mobile_service-record_wizard";
const PANEL_ID = "service-record-selected-case";
const MOM_APPROVAL_APPROVED = "approved";
const AUTH_LOST_PHONE_NOTICE = "안전을 위해 휴대폰 번호를 다시 확인해 주세요.";
const INSERTION_REFRESH_NOTICE = "회차 순서가 바뀌었어요. 새로고침한 뒤 회차와 날짜를 다시 확인해 주세요.";
const ROW_REVIEW_NOTICE = "기록이 바뀌었어요. 입력한 내용을 확인하고 최신 기록을 다시 열어 주세요.";
const ROW_RELOAD_NOTICE = "기록이 바뀌었어요. 입력한 내용을 확인한 뒤 페이지를 새로고침해 주세요.";
const RESPONSE_UNKNOWN_NOTICE = "제출 결과를 확인하지 못했어요. 입력 내용은 남아 있어요. 다시 제출하면 먼저 저장 여부를 확인해요.";
const LEGACY_RETRY_NOTICE = "제출 결과를 확인할 수 없어요. 최신 기록을 확인해 주세요. 결과를 확인할 때까지 다시 제출할 수 없어요.";
const WRITE_DEADLINE_MS = 30_000;
const LINK_RECHECK_DELAY_MS = 60_000;
const CONTEXT_REFRESH_INTERVAL_MS = 5 * 60_000;
const MIDNIGHT_RECHECK_DELAY_MS = 1000;
const KST_OFFSET_MS = 9 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_WINDOW_TIMER_MS = 24 * 60 * 60 * 1000 - 1;
const DRAFT_STORAGE_PREFIX = "daily-service-record-draft";
const SIGNED_DRAFT_STORAGE_PREFIX = "daily-service-record-signed-draft";
const EMPTY_DRAFT: Record<string, unknown> = {};
const FINALIZED_RECORD_STATUSES = new Set([
    "FINALIZING",
    "DOCUMENTS_CREATED",
    "COMPLETED",
    "FINALIZATION_FAILED",
]);

/* ───────────────────────── helpers ───────────────────────── */

// EM v1.0 client policy: a registered problem body resolves through the
// shared contract (catalog copy in the caller's locale); the upstream
// `message`/`error` strings are never rendered. Unverified bodies keep the
// locally authored fallback.
function problemMessage(status: number, data: unknown, fallback: string): string {
    const normalized = normalizeApiError(
        { response: { status, data } }, { locale: "ko-KR", operation: "mutation" },
    );
    return normalized.verified ? normalized.message : fallback;
}

/** Registered problem code from a parsed response body, if any. */
function problemCode(normalized: NormalizedApiError, body: unknown): string | undefined {
    if (normalized.verified && normalized.problem) return normalized.problem.code;
    if (body && typeof body === "object" && !Array.isArray(body)) {
        const code = (body as { code?: unknown }).code;
        if (typeof code === "string" && code.length > 0) return code;
    }
    return undefined;
}

function serviceDateErrorMessage(reason: unknown): string {
    switch (reason) {
        case "OUT_OF_RANGE": return "고를 수 있는 기간이 아니에요.";
        case "NOT_SERVICE_DAY": return "서비스를 하지 않는 날이에요.";
        case "TAKEN": return "다른 회차가 이미 고른 날이에요.";
        case "BEFORE_PREVIOUS": return ORDER_BEFORE;
        case "AFTER_NEXT": return ORDER_AFTER;
        case "NO_ROOM_FOR_GAP": return GAP_ROOM;
        default: return "고를 수 있는 날이 아니에요. 다른 날을 골라 주세요.";
    }
}

interface StoredSessionDraft {
    pageIdx: number;
    draft: Record<string, unknown>;
    revision?: number;
    editVersion?: string;
    recoverable?: boolean;
    target?: SessionTarget;
    baseline?: Record<string, unknown>;
    review?: DraftReview;
}
interface StoredFormState {
    header?: Record<string, string>;
    drafts?: Record<number, StoredSessionDraft>;
}
interface LegacyStoredFormState extends StoredFormState {
    day?: number;
    pageIdx?: number;
    draft?: Record<string, unknown>;
}

function openSessionIndexes(lockedDays: ReadonlySet<number>, totalSessions: number): number[] {
    const next = Math.max(0, ...lockedDays) + 1;
    return Array.from({ length: Math.min(totalSessions, next) }, (_, index) => index + 1)
        .filter((index) => !lockedDays.has(index));
}

type SessionForm = { day: number; marker: InsertionMarker; editing: boolean; target: SessionTarget; session?: TokenSession };
type MissingIntent = { plan: MissingSessionPlan; mode: MissingSessionMode; context: TokenServiceRecordContext; origin: SessionEdit | null };
type DraftReview = { target: SessionTarget; baseline?: Record<string, unknown>; draft: Record<string, unknown> };
type RecoveryPrompt = { form: SessionForm };
type SessionEdit = {
    form: SessionForm;
    draftRevision: number;
    draft: Record<string, unknown>;
    baseline: Record<string, unknown>;
    recovering: boolean;
    signedChanges?: Record<string, unknown>;
    review?: DraftReview;
};
type SubmitIntent = { form: SessionForm };
type SessionWrite = {
    edit: SessionEdit;
    deleting: boolean;
    storedDraft: StoredSessionDraft | undefined;
    signedDraft: StoredSignedDraft | null;
};
type SubmissionFence = {
    target: SessionTarget;
    state: "unknown" | "committed" | "conflict";
    firstSubmitBaseline?: Record<string, unknown>;
    bodies?: SubmissionBody[];
};

// The stable row key finds the draft after renumbering. Marker tracks its latest write;
// target and baseline are the original server snapshot used for recovery and review.
type StoredSignedDraft = {
    marker: InsertionMarker;
    revision: number;
    draft: Record<string, unknown>;
    baseline?: Record<string, unknown>;
    target?: SessionTarget;
    review?: DraftReview;
};

function signedRecordIdentity(session?: TokenSession): string | null {
    return session?.locked ? recordIdentity(session) : null;
}

function sameSignedRecord(before?: TokenSession, after?: TokenSession): boolean {
    const identity = signedRecordIdentity(before);
    return before === after || (identity !== null && identity === signedRecordIdentity(after));
}

function signedDraftKey(token: string, session?: TokenSession, scope?: string): string | null {
    const identity = session?.clientSignature ? signedRecordIdentity(session) : null;
    return identity ? (scope ? `${scope}:signed:${identity}` : `${SIGNED_DRAFT_STORAGE_PREFIX}:${token}:${identity}`) : null;
}

function readSignedDraftAtKey(key: string | null): StoredSignedDraft | null {
    if (!key) return null;
    try {
        const raw = window.sessionStorage.getItem(key);
        return raw ? JSON.parse(raw) as StoredSignedDraft : null;
    } catch {
        return null;
    }
}

// The unsuffixed key is the pre-insertion namespace, including legacy drafts.
// Keep older namespaces in this tab, without ever overlaying them on renumbered rows.
function draftStorageKey(token: string, marker: InsertionMarker, scope?: string) {
    const base = scope ?? `${DRAFT_STORAGE_PREFIX}:${token}`;
    return marker === null ? base : `${base}:${marker}`;
}
const isolatedDraftKey = (key: string, target: SessionTarget) =>
    `${key}:review:${target.day}:${target.rowVersion ?? target.rowId ?? "legacy"}`;
const readStoredFormState = (key: string): StoredFormState | null => {
    if (typeof window === "undefined") return null;
    try {
        const raw = window.sessionStorage.getItem(key);
        if (!raw) return null;
        const stored = JSON.parse(raw) as LegacyStoredFormState;
        const drafts = { ...stored.drafts };
        if (stored.day != null && stored.draft && !drafts[stored.day]) {
            drafts[stored.day] = { pageIdx: stored.pageIdx ?? 0, draft: stored.draft };
        }
        return { header: stored.header, drafts };
    } catch {
        return null;
    }
};
function sanitizeStoredBundleForm(value: StoredFormState): StoredFormState {
    const drafts = Object.fromEntries(Object.entries(value.drafts ?? {}).flatMap(([day, entry]) => {
        if (!/^[1-9]\d*$/.test(day) || !entry?.draft || typeof entry.draft !== "object"
            || !Number.isInteger(entry.pageIdx) || entry.pageIdx < 0 || entry.pageIdx >= DAY_PAGES.length) return [];
        return [[day, {
            ...entry,
            draft: sanitizeBundleDraft(entry.draft),
            baseline: entry.baseline && sanitizeBundleDraft(entry.baseline),
            review: entry.review && {
                ...entry.review,
                draft: sanitizeBundleDraft(entry.review.draft),
                baseline: entry.review.baseline && sanitizeBundleDraft(entry.review.baseline),
            },
        }]];
    }));
    return { header: value.header && sanitizeBundleHeader(value.header), drafts };
}

const writeStoredFormState = (key: string, value: StoredFormState | StoredSignedDraft | SubmissionFence) => {
    if (typeof window === "undefined") return false;
    try {
        window.sessionStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        // The form remains usable when session storage is unavailable.
        return false;
    }
};
const clearStoredFormState = (key: string) => {
    if (typeof window === "undefined") return;
    try {
        window.sessionStorage.removeItem(key);
    } catch {
        // Ignore storage cleanup failures after a successful server submission.
    }
};

function isCoveredDraft(latest: StoredSessionDraft, covered?: StoredSessionDraft): boolean {
    return Boolean(covered && covered.revision === latest.revision
        && (latest.revision !== undefined || sameValue(covered.draft, latest.draft)));
}

function isRecordFinalizedStatus(recordStatus?: string | null): boolean {
    return Boolean(recordStatus && FINALIZED_RECORD_STATUSES.has(recordStatus));
}

function requestConflict(status: number, body: unknown, pointer: string): boolean {
    return status === 409 && !!body && typeof body === "object" && "code" in body
        && body.code === "REQUEST_CONFLICT" && "errors" in body && Array.isArray(body.errors)
        && body.errors.some((error: unknown) => !!error && typeof error === "object"
            && "pointer" in error && error.pointer === pointer);
}

type Screen = "loading" | "invalid" | "load-failed" | "phone" | "service" | "overview" | "day" | "done";
type HistoryMode = "none" | "push" | "replace";

type ReadRun = { isCurrent: () => boolean; wait: (ms: number) => Promise<void>; signal: AbortSignal };
type ReadControl = { generation: number; abortOnSupersession: boolean; cancelWait?: () => void; controller?: AbortController };
type GetTimeoutReason = () => DOMException | undefined;
type BundleWrite = {
    mode: HistoryMode;
    acknowledged: boolean;
    result: (data: TokenServiceRecordContext) => "confirmed" | "unchanged" | "conflict";
};
function isTokenContext(data: unknown): data is TokenServiceRecordContext {
    if (!data || typeof data !== "object") return false;
    const { sessions, totalSessions } = data as Partial<TokenServiceRecordContext>;
    return Array.isArray(sessions) && Number.isInteger(totalSessions);
}

type FailedLoad = { historyMode: HistoryMode; afterWrite: boolean; sessionWrite?: SessionWrite };
type ReadResult<T> =
    | { kind: "ok"; data: T }
    | { kind: "definitive"; status: number; data: T | null }
    | { kind: "exhausted" }
    | { kind: "stopped" };

function beginRead(control: ReadControl, isAlive: () => boolean): ReadRun {
    const generation = ++control.generation;
    if (control.abortOnSupersession) control.controller?.abort();
    const controller = new AbortController();
    control.controller = controller;
    control.cancelWait?.();
    return {
        signal: controller.signal,
        isCurrent: () => isAlive() && generation === control.generation,
        wait: (ms) => new Promise<void>((resolve) => {
            const finish = () => {
                clearTimeout(timer);
                control.cancelWait = undefined;
                resolve();
            };
            const timer = setTimeout(finish, ms);
            control.cancelWait = finish;
        }),
    };
}

function getServiceRecordRequestContext(path: string, method: string) {
    return {
        operation: getServiceRecordOperation(path, method),
        method,
        path: `/api/service-record/[Filtered]${path}`,
    };
}

/** Limits one read that has no retries, including its body, to the same time as a retried attempt. */
async function readOnce<T>(
    path: string,
    request: (path: string, init: RequestInit, getTimeoutReason: GetTimeoutReason) => Promise<Response>,
    isCurrent: () => boolean,
    lifetime?: AbortSignal,
): Promise<{ status: number; data: T | null }> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (lifetime?.aborted) return { status: 0, data: null };
    lifetime?.addEventListener("abort", cancel, { once: true });
    let timeoutReason: DOMException | undefined;
    const timer = setTimeout(() => {
        timeoutReason = new DOMException("The operation timed out.", "TimeoutError");
        controller.abort(timeoutReason);
    }, READ_ATTEMPT_TIMEOUT_MS);
    try {
        const response = await request(path, { signal: controller.signal }, () => timeoutReason);
        const { status } = response;
        if (!response.ok || !isCurrent()) return { status, data: null };
        try {
            const data: T = await response.json();
            return { status, data };
        } catch (error) {
            // The request wrapper reports a timeout before the headers, but not one during the body.
            if (timeoutReason && isCurrent()) {
                captureServiceRecordError(timeoutReason, getServiceRecordRequestContext(path, "GET"));
            }
            throw error;
        }
    } finally {
        clearTimeout(timer);
        lifetime?.removeEventListener("abort", cancel);
    }
}

async function readWithRetry<T>(
    path: string,
    request: (path: string, init: RequestInit, getTimeoutReason: GetTimeoutReason) => Promise<Response>,
    run: ReadRun,
): Promise<ReadResult<T>> {
    for (let retry = 0; run.isCurrent(); retry++) {
        const controller = new AbortController();
        const cancel = () => controller.abort();
        run.signal.addEventListener("abort", cancel, { once: true });
        // Older engines abort without exposing the reason on the signal.
        let timeoutReason: DOMException | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let definitiveLinkStatus: number | undefined;
        const deadline = new Promise<ReadResult<T> | undefined>((resolve) => {
            timer = setTimeout(() => {
                if (run.isCurrent()) {
                    timeoutReason = new DOMException("The operation timed out.", "TimeoutError");
                    controller.abort(timeoutReason);
                }
                resolve(definitiveLinkStatus === undefined ? undefined
                    : { kind: "definitive", status: definitiveLinkStatus, data: null });
            }, READ_ATTEMPT_TIMEOUT_MS);
        });
        const attempt = async (): Promise<ReadResult<T> | undefined> => {
            try {
                const response = await request(path, { signal: controller.signal }, () => timeoutReason);
                if (!run.isCurrent() || controller.signal.aborted || isTransientReadStatus(response.status)) return;
                if (!response.ok) {
                    if (path === "/link") definitiveLinkStatus = response.status;
                    const data: T | null = path === "/link" ? await response.json().catch(() => null) : null;
                    return { kind: "definitive", status: response.status, data: controller.signal.aborted ? null : data };
                }
                try {
                    const data: T = await response.json();
                    return run.isCurrent() && !controller.signal.aborted ? { kind: "ok", data } : undefined;
                } catch {
                    if (run.isCurrent()) {
                        const requestContext = getServiceRecordRequestContext(path, "GET");
                        if (controller.signal.aborted) {
                            captureServiceRecordError(timeoutReason, requestContext);
                        } else {
                            captureServiceRecordUnreadableBody(response, requestContext);
                        }
                    }
                }
            } catch {
                // The request wrapper already reports rejected fetches.
            }
        };
        try {
            const result = await Promise.race([attempt(), deadline]);
            if (result) return result;
        } finally {
            clearTimeout(timer);
            run.signal.removeEventListener("abort", cancel);
        }
        if (!run.isCurrent()) break;
        if (retry === MAX_READ_RETRIES) return { kind: "exhausted" };
        await run.wait(getReadRetryDelay(retry));
    }
    return { kind: "stopped" };
}

interface WizardHistoryTarget {
    screen: "phone" | "service" | "overview" | "day" | "done";
    day?: number;
    pageIdx?: number;
    marker?: InsertionMarker;
    signedRow?: string | null;
}

const HISTORY_SCREENS = new Set<WizardHistoryTarget["screen"]>([
    "phone",
    "service",
    "overview",
    "day",
    "done",
]);

function writeWizardHistory(
    screen: Screen,
    mode: Exclude<HistoryMode, "none">,
    day?: number,
    pageIdx?: number,
    selectionKey?: string,
    form?: SessionForm | null,
): void {
    if (typeof window === "undefined") return;

    const url = new URL(window.location.href);
    if (HISTORY_SCREENS.has(screen as WizardHistoryTarget["screen"])) {
        url.searchParams.set("step", screen);
    } else {
        url.searchParams.delete("step");
    }
    if (screen === "day" && day !== undefined && pageIdx !== undefined) {
        url.searchParams.set("day", String(day));
        url.searchParams.set("page", String(pageIdx));
    } else {
        url.searchParams.delete("day");
        url.searchParams.delete("page");
    }

    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    const state = {
        ...(selectionKey ? { serviceRecordCase: selectionKey } : {}),
        ...(screen === "day" && form ? {
            serviceRecordInsertionMarker: form.marker,
            serviceRecordSignedRow: signedRecordIdentity(form.session),
        } : {}),
    };
    if (mode === "push") window.history.pushState(state, "", nextUrl);
    else window.history.replaceState(state, "", nextUrl);
}

function readWizardHistory(): WizardHistoryTarget | null {
    if (typeof window === "undefined") return null;

    const params = new URLSearchParams(window.location.search);
    const screen = params.get("step");
    if (!screen || !HISTORY_SCREENS.has(screen as WizardHistoryTarget["screen"])) return null;
    if (screen !== "day") return { screen: screen as WizardHistoryTarget["screen"] };

    const rawDay = params.get("day");
    const rawPageIdx = params.get("page");
    if (rawDay === null || rawPageIdx === null) return null;

    const day = Number(rawDay);
    const pageIdx = Number(rawPageIdx);
    if (!Number.isInteger(day) || !Number.isInteger(pageIdx)) return null;
    return { screen: "day", day, pageIdx,
        marker: window.history.state?.serviceRecordInsertionMarker ?? null,
        signedRow: window.history.state?.serviceRecordSignedRow ?? null,
    };
}

export function ServiceRecordTokenFlow({ rawToken, token }: { rawToken: string; token: string }) {
    const bundled = isServiceRecordBundleToken(token);
    const [bundle, setBundle] = useState<ServiceRecordLinkCasesResponse | null>(null);
    const bundleRef = useRef<ServiceRecordLinkCasesResponse | null>(null);
    const selectedRef = useRef<ServiceRecordLinkCaseSummary | undefined>(undefined);
    const [selected, setSelected] = useState<ServiceRecordLinkCaseSummary>();
    const [caregiver, setCaregiver] = useState<string>();
    const unsavedDrafts = useRef(new Set<string>());
    const [draftWarning, setDraftWarning] = useState(false);
    const [caseSwitch, setCaseSwitch] = useState<(() => void) | null>(null);
    const [completion, setCompletion] = useState<{
        label: string; day: number; date: string; continuation: CaseContinuation;
    } | null>(null);
    const [caseNotice, setCaseNotice] = useState<string | null>(null);
    const busyRef = useRef(false);
    const pendingWrite = useRef<BundleWrite | null>(null);
    const pendingSessionCheck = useRef<(() => Promise<void>) | null>(null);
    const [awaitingWriteCheck, setAwaitingWriteCheck] = useState(false);
    const backgroundRead = useRef<AbortController | null>(null);
    const mounted = useRef(false);
    const readControl = useRef<ReadControl>({ generation: 0, abortOnSupersession: bundled });
    const contextIsStale = useRef(false);
    const recoverCase = useRef<((mode: HistoryMode, run: ReadRun) => Promise<void>) | null>(null);
    const refreshBundle = useRef<((signal: AbortSignal) => Promise<void>) | null>(null);
    const openLink = useRef<((options: FailedLoad) => Promise<void>) | null>(null);
    const failedLoad = useRef<FailedLoad>({ historyMode: "replace", afterWrite: false });
    const closed = useRef(false);
    const pendingLinkRecheck = useRef<Promise<boolean> | null>(null);
    const contextGeneration = useRef(0);
    const refreshingContext = useRef<Promise<void> | null>(null);
    useLayoutEffect(() => {
        const control = readControl.current;
        mounted.current = true;
        return () => {
            mounted.current = false;
            control.cancelWait?.();
            if (control.abortOnSupersession) control.controller?.abort();
            backgroundRead.current?.abort();
        };
    }, []);
    const [invalidReason, setInvalidReason] = useState<ServiceRecordLinkInvalidReason | null>(null);
    const [loadFailedAfterWrite, setLoadFailedAfterWrite] = useState(false);

    // A pasted link with trailing junk resolves to the clean token: show the clean URL so a reload or share uses it.
    useEffect(() => {
        if (!token || token === rawToken) return;
        const { search, hash } = window.location;
        window.history.replaceState(window.history.state, "", `/service-record/${encodeURIComponent(token)}${search}${hash}`);
    }, [rawToken, token]);

    const [screen, setScreen] = useState<Screen>("loading");
    const [phone, setPhone] = useState("");
    const [phoneError, setPhoneError] = useState<string | null>(null);
    const [phoneFieldError, setPhoneFieldError] = useState<string | null>(null);
    const [phoneNotice, setPhoneNotice] = useState<string | null>(null);
    const [ctx, setCtx] = useState<TokenServiceRecordContext | null>(null);
    const currentContext = useRef<TokenServiceRecordContext | null>(null);
    const signedHistoryEdits = useRef(new Map<number, SessionEdit>());
    const slotDrafts = useRef(new Map<string, StoredFormState | null>());
    const signedDrafts = useRef(new Map<string, StoredSignedDraft | null>());
    const fences = useRef(new Map<string, SubmissionFence | null>());

    const persistDraftValue = useCallback((key: string, value: StoredFormState | StoredSignedDraft | SubmissionFence | null) => {
        if (!value) clearStoredFormState(key);
        const stored = !value || writeStoredFormState(key, value);
        if (bundled) {
            if (stored) unsavedDrafts.current.delete(key);
            else unsavedDrafts.current.add(key);
            setDraftWarning(unsavedDrafts.current.size > 0);
        }
        return stored;
    }, [bundled]);

    const pruneBundleDrafts = useCallback((scope: string, allowed: string[]) => {
        const prefix = bundleDraftPrefix(scope);
        const prune = (key: string) => {
            if (!key.startsWith(prefix) || allowed.some((base) => key === base || key.startsWith(`${base}:`))) return;
            slotDrafts.current.delete(key);
            signedDrafts.current.delete(key);
            fences.current.delete(key);
            unsavedDrafts.current.delete(key);
            clearStoredFormState(key);
        };
        slotDrafts.current.forEach((_, key) => prune(key));
        signedDrafts.current.forEach((_, key) => prune(key));
        fences.current.forEach((_, key) => prune(key));
        try {
            Object.keys(window.sessionStorage).forEach(prune);
        } catch {
            // In-memory entries have already been cleared.
        }
        setDraftWarning(unsavedDrafts.current.size > 0);
    }, []);

    const readSlotDrafts = useCallback((key: string) => {
        if (slotDrafts.current.has(key)) return slotDrafts.current.get(key) ?? null;
        const stored = readStoredFormState(key);
        return bundled && stored ? sanitizeStoredBundleForm(stored) : stored;
    }, [bundled]);
    const saveSlotDrafts = useCallback((key: string, value: StoredFormState | null) => {
        const safe = bundled && value ? sanitizeStoredBundleForm(value) : value;
        slotDrafts.current.set(key, safe);
        persistDraftValue(key, safe);
    }, [bundled, persistDraftValue]);
    const readSignedDraft = useCallback((session: TokenSession | undefined, target: SessionTarget) => {
        const key = signedDraftKey(token, session, target.draftScope);
        if (!key) return null;
        const saved = signedDrafts.current.has(key) ? signedDrafts.current.get(key) ?? null : readSignedDraftAtKey(key);
        const original = saved?.target ?? saved?.review?.target;
        return original && !sameSignedDraftRecord(original, target) ? null : saved;
    }, [token]);
    const saveSignedDraft = useCallback((key: string, value: StoredSignedDraft | null) => {
        signedDrafts.current.set(key, value);
        return persistDraftValue(key, value);
    }, [persistDraftValue]);
    const fenceKey = useCallback((target: SessionTarget) =>
        `${draftStorageKey(token, target.marker, target.draftScope)}:submission:${target.day}`, [token]);
    const readFence = useCallback((target: SessionTarget) => {
        const key = fenceKey(target);
        if (fences.current.has(key)) return fences.current.get(key) ?? null;
        try {
            const raw = window.sessionStorage.getItem(key);
            const value: SubmissionFence | null = raw ? JSON.parse(raw) : null;
            return value?.target && ["unknown", "committed", "conflict"].includes(value.state) ? value : null;
        } catch {
            return null;
        }
    }, [fenceKey]);
    const saveFence = useCallback((target: SessionTarget, fence: SubmissionFence | null) => {
        const key = fenceKey(target);
        fences.current.set(key, fence);
        // Full requests, including signatures, exist only in memory.
        persistDraftValue(key, fence ? {
            target: fence.target, state: fence.state, firstSubmitBaseline: fence.firstSubmitBaseline,
        } : null);
    }, [fenceKey, persistDraftValue]);

    const findUncertainSlotRecovery = useCallback((
        session: TokenSession | undefined, target: SessionTarget, slotDraft?: StoredSessionDraft,
    ): StoredSessionDraft | undefined => {
        if (!slotDraft?.target || !signedDraftKey(token, session, target.draftScope) || !target.rowVersion) return;
        const fence = readFence(target);
        if (fence?.state !== "unknown" || !fence.target.rowVersion
            || !sameSignedDraftRecord(fence.target, target) || !sameSlot(fence.target, target)
            || !sameVersion(slotDraft.target, fence.target) || sameVersion(fence.target, target)) return;
        return {
            ...slotDraft, recoverable: true,
            review: slotDraft.review ?? {
                target: fence.target, baseline: fence.firstSubmitBaseline ?? slotDraft.baseline, draft: slotDraft.draft,
            },
        };
    }, [readFence, token]);

    const replaceContext = useCallback((context: TokenServiceRecordContext | null) => {
        if (!context) signedHistoryEdits.current.clear();
        currentContext.current = context;
        contextIsStale.current = false;
        setCtx(context);
    }, []);
    const [header, setHeader] = useState<Record<string, string>>({ deliveryType: "자연분만" });
    const [day, setDay] = useState(1);
    const [pageIdx, setPageIdx] = useState(0);
    const [edit, setEdit] = useState<SessionEdit | null>(null);
    const activeEdit = useRef<SessionEdit | null>(null);
    const replaceEdit = useCallback((next: SessionEdit | null) => {
        activeEdit.current = next;
        setEdit(next);
    }, []);
    const form = edit?.form ?? null;
    const draft = edit?.draft ?? EMPTY_DRAFT;
    const nextRevision = useRef(0);
    const pendingSessionWrite = useRef<SessionWrite | null>(null);
    const [sessionWrite, setSessionWrite] = useState<SessionWrite | null>(null);
    const reloadingSessionWrite = useRef<SessionWrite | undefined>(undefined);
    const editing = form?.editing ?? false;
    const [clientSignature, setMomSignature] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [submitConfirmation, setSubmitConfirmation] = useState<SubmitIntent | null>(null);
    const submitIntent = useRef<SubmitIntent | null>(null);
    const [reviewForm, setReviewForm] = useState<SessionForm | null>(null);
    const [errorNotificationMessage, setErrorNotificationMessage] = useState<string | null>(null);
    const [missingIntent, setMissingIntent] = useState<MissingIntent | null>(null);
    const changingSessions = useRef(false);
    const [dateSheetOpen, setDateSheetOpen] = useState(false);
    const [deleteConfirmation, setDeleteConfirmation] = useState<SubmitIntent | null>(null);
    const deleteIntent = useRef<SubmitIntent | null>(null);
    const [recoveryPrompt, setRecoveryPrompt] = useState<RecoveryPrompt | null>(null);
    const activeRecovery = useRef<RecoveryPrompt | null>(null);
    const replaceRecoveryPrompt = useCallback((prompt: RecoveryPrompt | null) => {
        activeRecovery.current = prompt;
        setRecoveryPrompt(prompt);
    }, []);
    const openRecoveryPrompt = useCallback((
        form: SessionForm, context: TokenServiceRecordContext, slotDraft?: StoredSessionDraft,
    ) => {
        if (!form.editing || isSessionLocked(form, pendingSessionWrite.current)) return;
        const saved = readSignedDraft(form.session, form.target);
        if (!saved && !canRecoverSlotDraft(slotDraft, form.target)) {
            const recoverable = findUncertainSlotRecovery(form.session, form.target, slotDraft);
            if (!recoverable) return;
            // Keep the slot draft available even if the caregiver reviews the fresh row first.
            const slotKey = draftStorageKey(token, form.marker, form.target.draftScope);
            const stored = readSlotDrafts(slotKey);
            saveSlotDrafts(slotKey, { ...stored, drafts: { ...stored?.drafts, [form.day]: recoverable } });
        }
        const key = signedDraftKey(token, form.session, form.target.draftScope);
        if (key && saved && !saved.review && (!saved.baseline || !saved.target)) {
            // A fresh row cannot supply the legacy draft's baseline after insertion or a target change.
            const matchesSnapshot = saved.marker === form.marker && (!saved.target || sameVersion(saved.target, form.target));
            const baseline = saved.baseline ?? (matchesSnapshot ? initializeDraft(form.day, context) : undefined);
            if (baseline) saveSignedDraft(key, { ...saved, baseline, target: saved.target ?? form.target });
        }
        replaceRecoveryPrompt({ form });
    }, [findUncertainSlotRecovery, readSignedDraft, readSlotDrafts, replaceRecoveryPrompt, saveSignedDraft, saveSlotDrafts, token]);
    const [serviceDateError, setServiceDateError] = useState<string | null>(null);
    const activeKey = useCallback(() => {
        const scope = bundleRef.current?.draftScopeId;
        const chosen = selectedRef.current;
        return scope && chosen ? caseDraftKey(scope, chosen) : undefined;
    }, []);

    const clearBundle = useCallback(() => {
        const scope = bundleRef.current?.draftScopeId;
        if (scope) {
            pruneBundleDrafts(scope, []);
            rememberLastCase(scope, undefined);
        }
        pendingWrite.current = null;
        pendingSessionCheck.current = null;
        setAwaitingWriteCheck(false);
        bundleRef.current = null;
        selectedRef.current = undefined;
        setBundle(null);
        setSelected(undefined);
        setCaregiver(undefined);
        setMomSignature(null);
        replaceEdit(null);
        setHeader({ deliveryType: "자연분만" });
        setCaseSwitch(null);
        setCompletion(null);
        setDraftWarning(false);
        setCaseNotice(null);
    }, [pruneBundleDrafts, replaceEdit]);

    const publishBundle = useCallback((list: ServiceRecordLinkCasesResponse) => {
        const previous = bundleRef.current;
        const { draftScopeId: scope, cases } = list;
        if (previous && previous.draftScopeId !== scope) clearBundle();
        pruneBundleDrafts(scope, cases.filter((item) => item.status === "writable")
            .map((item) => caseDraftKey(scope, item)));
        bundleRef.current = list;
        setBundle(list);
    }, [clearBundle, pruneBundleDrafts]);

    const navigateTo = useCallback((
        nextScreen: Screen,
        options: { mode?: HistoryMode; day?: number; pageIdx?: number; failedLoad?: FailedLoad; keepForm?: boolean } = {},
    ) => {
        if (!mounted.current || (closed.current && nextScreen !== "invalid")) return;
        setScreen(nextScreen);
        if (options.failedLoad) {
            failedLoad.current = options.failedLoad;
        }
        setLoadFailedAfterWrite(options.failedLoad?.afterWrite ?? false);
        // The submit dialog describes the day that was open when it was raised; any navigation retires it.
        submitIntent.current = null;
        deleteIntent.current = null;
        setSubmitConfirmation(null);
        setReviewForm(null);
        setDateSheetOpen(false);
        setMissingIntent(null);
        setDeleteConfirmation(null);
        replaceRecoveryPrompt(null);
        setServiceDateError(null);
        if (nextScreen !== "day" && !options.keepForm) replaceEdit(null);
        if (options.day !== undefined) setDay(options.day);
        if (options.pageIdx !== undefined) setPageIdx(options.pageIdx);
        if (options.mode && options.mode !== "none") {
            writeWizardHistory(nextScreen, options.mode, options.day, options.pageIdx, activeKey(), activeEdit.current?.form);
        }
    }, [activeKey, replaceEdit, replaceRecoveryPrompt]);

    function matchesContext(marker: InsertionMarker, generation = contextGeneration.current): boolean {
        return mounted.current && !closed.current && !contextIsStale.current
            && generation === contextGeneration.current
            && currentContext.current !== null && markerOf(currentContext.current) === marker;
    }

    function isCurrentForm(origin: SessionForm | null): origin is SessionForm {
        return origin !== null && origin === activeEdit.current?.form && matchesContext(origin.marker);
    }

    const canUseLocalContext = useCallback((context: TokenServiceRecordContext) => {
        // The visible form and its history still own local input during a session write's reload.
        return mounted.current && !closed.current && context === currentContext.current
            && (!contextIsStale.current || reloadingSessionWrite.current !== undefined);
    }, []);

    function canEditLocalForm(origin: SessionForm | null): origin is SessionForm {
        return origin !== null && origin === activeEdit.current?.form && ctx !== null
            && canUseLocalContext(ctx) && origin.marker === markerOf(ctx)
            && !isSessionLocked(origin, pendingSessionWrite.current);
    }

    function canMutate(origin: SessionForm | null): origin is SessionForm {
        const choice = selectedRef.current;
        return isCurrentForm(origin) && !pendingSessionWrite.current && !busyRef.current
            && !pendingSessionCheck.current && !pendingWrite.current
            && (!bundled || (choice?.status === "writable" && origin.target.caseId === choice.caseId
                && origin.target.draftScope === activeKey()));
    }

    const activateForm = useCallback((
        day: number,
        context: TokenServiceRecordContext,
        editing: boolean,
        storedDraft?: StoredSessionDraft,
        historyEdit?: SessionEdit,
    ) => {
        const form = makeSessionForm(day, context, editing);
        const pending = pendingSessionWrite.current;
        if (pending && isSessionLocked(form, pending) && sameRow(pending.edit.form.target, form.target)) {
            replaceEdit({ ...pending.edit, form });
        } else if (historyEdit) {
            replaceEdit(rebaseSessionEdit(historyEdit, form, context));
        } else {
            const baseline = initializeDraft(day, context);
            const bound = storedDraft?.target;
            const applicable = !bound || sameRow(bound, form.target);
            const saved = applicable ? storedDraft : undefined;
            const changes = saved?.baseline ? changedDraftFields(saved.draft, saved.baseline) : saved?.draft;
            const fence = readFence(form.target);
            const changedFence = fence && fence.target.versioned && sameRow(fence.target, form.target)
                && !sameVersion(fence.target, form.target);
            const needsReview = Boolean(changedFence || (bound && applicable && (
                (bound.versioned && !form.target.versioned)
                || (!bound.occupied && !sameVersion(bound, form.target))
                || (changes && saved?.baseline && hasDraftConflict(changes, saved.baseline, baseline))
            )));
            const revision = saved?.revision ?? 0;
            nextRevision.current = Math.max(nextRevision.current, revision);
            const draft = initializeDraft(day, context, changes ? { draft: changes } : undefined);
            replaceEdit({
                form, draftRevision: revision, baseline, draft,
                review: saved?.review ?? (needsReview ? {
                    target: changedFence ? fence.target : bound ?? form.target,
                    draft: saved?.draft ?? draft, baseline: saved?.baseline ?? baseline,
                } : undefined),
                recovering: Boolean(!editing && saved?.recoverable),
            });
        }
        setMomSignature(null);
        return form;
    }, [readFence, replaceEdit]);

    const api = useCallback(
        async (
            path: string,
            init: RequestInit = {},
            includeJsonHeaders = true,
            getTimeoutReason?: GetTimeoutReason,
            caseId = selectedRef.current?.caseId,
        ) => {
            const requestContext = getServiceRecordRequestContext(path, init.method ?? "GET");

            try {
                const url = `/api/service-record/${token}${path}`;
                if (bundled && isCaseRequest(path) && !caseId) throw new Error("Missing selected service record");
                const headers = caregiverHeaders(path, bundled ? caseId : undefined, includeJsonHeaders);
                const response = Object.keys(headers).length
                    ? await fetch(url, { ...init, headers: { ...headers, ...init.headers } })
                    : init.signal ? await fetch(url, { signal: init.signal }) : await fetch(url);

                captureServiceRecordResponseError(response, requestContext);
                return response;
            } catch (error) {
                const timeoutReason = getTimeoutReason?.();
                if (!init.signal?.aborted || timeoutReason) captureServiceRecordError(timeoutReason ?? error, requestContext);
                throw error;
            }
        },
        [bundled, token],
    );

    async function writeHeader(init: RequestInit, caseId?: string) {
        if (!bundled) return api("/header", init);
        const controller = new AbortController();
        let timeoutReason: DOMException | undefined;
        const timer = setTimeout(() => {
            timeoutReason = new DOMException("The operation timed out.", "TimeoutError");
            controller.abort(timeoutReason);
        }, READ_ATTEMPT_TIMEOUT_MS);
        try {
            return await api("/header", { ...init, signal: controller.signal }, true, () => timeoutReason, caseId);
        } finally {
            clearTimeout(timer);
        }
    }

    const recheckLinkUnavailable = useCallback(() => {
        async function checkLink() {
            try {
                const { data } = await readOnce<unknown>(
                    "/link", (path, init, getTimeoutReason) => api(path, init, false, getTimeoutReason),
                    () => mounted.current && !closed.current,
                );
                return data !== null && typeof data === "object" && "valid" in data && data.valid === false;
            } catch {
                return false;
            }
        }

        // A cutoff check and an auth failure can arrive together.
        pendingLinkRecheck.current ??= checkLink().finally(() => { pendingLinkRecheck.current = null; });
        return pendingLinkRecheck.current;
    }, [api]);

    const showUnavailable = useCallback(() => {
        if (!mounted.current || closed.current) return;
        closed.current = true;
        if (bundled) clearBundle();
        replaceContext(null);
        replaceContext(null);
        setPhoneNotice(null);
        setErrorNotificationMessage(null);
        setBusy(false);
        setInvalidReason("unavailable");
        navigateTo("invalid", { mode: "replace" });
    }, [bundled, clearBundle, navigateTo, replaceContext]);

    const closesAt = ctx?.termination?.closesAt;
    useEffect(() => {
        const cutoff = closesAt ? Date.parse(closesAt) : NaN;
        if (bundled || !Number.isFinite(cutoff)) return;

        let timer: number;
        let active = true;
        let checking = false;
        let nextCheckAt = cutoff;

        function scheduleCheck() {
            window.clearTimeout(timer);
            const delay = Math.min(MAX_WINDOW_TIMER_MS, Math.max(0, nextCheckAt - Date.now()));
            timer = window.setTimeout(() => { void check(); }, delay);
        }

        async function check() {
            if (!active || closed.current || checking) return;
            if (Date.now() < nextCheckAt) {
                scheduleCheck();
                return;
            }
            window.clearTimeout(timer);
            checking = true;
            const unavailable = await recheckLinkUnavailable();
            checking = false;
            if (!active || closed.current) return;
            if (unavailable) {
                showUnavailable();
                return;
            }
            nextCheckAt = Math.max(cutoff, Date.now() + LINK_RECHECK_DELAY_MS);
            scheduleCheck();
        }

        function checkOnReturn() {
            if (Date.now() >= nextCheckAt) void check();
        }

        function checkWhenVisible() {
            if (document.visibilityState === "visible") checkOnReturn();
        }

        scheduleCheck();
        document.addEventListener("visibilitychange", checkWhenVisible);
        window.addEventListener("focus", checkOnReturn);
        return () => {
            active = false;
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", checkWhenVisible);
            window.removeEventListener("focus", checkOnReturn);
        };
    }, [bundled, closesAt, recheckLinkUnavailable, showUnavailable]);

    const redirectAfterAuthLoss = useCallback(async (
        mode: HistoryMode,
        notice: string | null = null,
        isCurrent?: () => boolean,
    ) => {
        if (bundled && isCurrent?.() !== false) {
            clearBundle();
            replaceContext(null);
            navigateTo("loading");
        }
        const unavailable = await recheckLinkUnavailable();
        if (!mounted.current || closed.current || isCurrent?.() === false) return;
        if (unavailable) {
            showUnavailable();
            return;
        }
        replaceContext(null);
        if (notice) {
            setPhoneError(null);
            setPhoneFieldError(null);
            setPhoneNotice(notice);
        }
        navigateTo("phone", { mode });
    }, [bundled, clearBundle, navigateTo, recheckLinkUnavailable, replaceContext, showUnavailable]);

    const showDay = useCallback((
        data: TokenServiceRecordContext,
        index: number,
        mode: HistoryMode,
        options: { history?: WizardHistoryTarget; editExisting?: boolean; continuationDate?: string } = {},
    ): boolean => {
        if (!data.header || index < 1 || index > data.totalSessions || isRecordFinalizedStatus(data.recordStatus)
            || (bundled && selectedRef.current?.status !== "writable")) return false;
        const origin = makeSessionForm(index, data, Boolean(data.sessions.find((row) => row.sessionIndex === index)?.locked));
        const { session, target, editing } = origin;
        if (options.editExisting && !editing) return false;
        if (options.history && (options.history.marker !== origin.marker
            || options.history.signedRow !== signedRecordIdentity(session))) return false;
        if (!editing) {
            const submitted = new Set(data.sessions.filter((row) => row.locked).map((row) => row.sessionIndex));
            if (!openSessionIndexes(submitted, data.totalSessions).includes(index)) return false;
        }
        const stored = readSlotDrafts(draftStorageKey(token, origin.marker, target.draftScope))?.drafts?.[index];
        const storedDraft = !editing && (!stored?.target || sameRow(stored.target, target)) && !stored?.editVersion
            ? stored : undefined;
        const date = options.continuationDate;
        if (date) {
            const planned = data.plannedSessionDates?.find((row) => row.sessionIndex === index);
            const serverDate = (session?.serviceDate || planned?.serviceDate)?.slice(0, 10);
            if (editing || (serverDate && serverDate !== date) || (storedDraft?.draft._date && storedDraft.draft._date !== date)
                || (data.termination && date > data.termination.day)) return false;
        }
        const requestedPage = options.history?.pageIdx ?? (editing ? DAY_PAGES.length - 1 : storedDraft?.pageIdx ?? 0);
        signedHistoryEdits.current.delete(index);
        // Prior bundle drafts for signed rows were keyed by the server's edit timestamp.
        const oldSignedDraft = editing && stored?.editVersion
            && stored.editVersion === (session?.updatedAt ?? session?.submittedAt) ? stored : undefined;
        const activated = activateForm(index, data, editing, storedDraft ?? oldSignedDraft);
        const edit = activeEdit.current;
        if (date && edit) replaceEdit({ ...edit, draft: { ...edit.draft, _date: date } });
        navigateTo("day", { mode, day: index, pageIdx: Math.min(Math.max(requestedPage, 0), DAY_PAGES.length - 1) });
        openRecoveryPrompt(activated, data, stored);
        if (activeEdit.current?.review) setErrorNotificationMessage(ROW_REVIEW_NOTICE);
        return true;
    }, [activateForm, bundled, navigateTo, openRecoveryPrompt, readSlotDrafts, replaceEdit, token]);

    const applyLoadedContext = useCallback((
        data: TokenServiceRecordContext,
        mode: HistoryMode,
        sessionWrite?: SessionWrite,
        history?: WizardHistoryTarget,
        continuation?: { index: number; date: string },
    ) => {
        const previous = currentContext.current;
        const currentEdit = activeEdit.current;
        const currentForm = currentEdit?.form;
        const locked = new Set(data.sessions.filter((session) => session.locked).map((session) => session.sessionIndex));
        const chosen = selectedRef.current;
        const list = bundleRef.current;
        if (chosen && list) {
            setCaregiver(data.employee?.name);
            const updated = { ...chosen, progress: { submittedSessions: locked.size, totalSessions: data.totalSessions } };
            const nextList = { ...list, cases: list.cases.map((item) => sameAssignment(item, updated) ? updated : item) };
            bundleRef.current = nextList;
            selectedRef.current = updated;
            setBundle(nextList);
            setSelected(updated);
        }
        const finalized = isRecordFinalizedStatus(data.recordStatus) || Boolean(chosen && chosen.status !== "writable");
        if (!sessionWrite || !previous || markerOf(previous) !== markerOf(data) || finalized) {
            signedHistoryEdits.current.clear();
        }
        if (sessionWrite && currentForm && !isSessionLocked(currentForm, sessionWrite) && data.header && !finalized) {
            const fresh = makeSessionForm(currentForm.day, data, currentForm.editing);
            const stillEnterable = currentForm.editing ? Boolean(fresh.session?.locked)
                : openSessionIndexes(locked, data.totalSessions).includes(currentForm.day);
            if (stillEnterable && sameRow(currentForm.target, fresh.target)) {
                const next = rebaseSessionEdit(currentEdit, fresh, data);
                if (currentForm.editing && signedHistoryEdits.current.has(currentForm.day)) {
                    signedHistoryEdits.current.set(currentForm.day, next);
                }
                replaceContext(data);
                replaceEdit(next);
                const prompt = activeRecovery.current;
                replaceRecoveryPrompt(prompt?.form === currentForm ? { form: fresh } : null);
                if (!sameVersion(currentForm.target, fresh.target)) setMomSignature(null);
                setSubmitConfirmation(null);
                setDeleteConfirmation(null);
                setDateSheetOpen(false);
                if (next.review) setErrorNotificationMessage(ROW_REVIEW_NOTICE);
                setScreen("day");
                setLoadFailedAfterWrite(false);
                return;
            }
        }
        const key = draftStorageKey(token, markerOf(data), data.selection?.draftKey);
        const stored = readSlotDrafts(key);
        const serverHeader = (data.header as Record<string, string>) ?? {};
        const nextHeader = data.header
            ? { deliveryType: "자연분만", ...serverHeader }
            : { deliveryType: "자연분만", ...(stored?.header ?? {}) };
        replaceContext(data);
        setHeader(nextHeader);
        setMomSignature(null);

        const allSubmitted = data.totalSessions > 0 && locked.size === data.totalSessions;
        const hasRecoverableDraft = allSubmitted && !finalized && (
            Object.values(stored?.drafts ?? {}).some((draft) => draft.recoverable)
            || data.sessions.some((session) => {
                const target = sessionTarget(data, session.sessionIndex);
                return readSignedDraft(session, target) !== null
                    || findUncertainSlotRecovery(session, target, stored?.drafts?.[target.day]) !== undefined;
            })
        );
        if (allSubmitted && !hasRecoverableDraft) {
            navigateTo("done", { mode });
        } else if (history?.screen === "day" && history.day !== undefined && showDay(data, history.day, mode, { history })) {
            return;
        } else if (continuation && showDay(data, continuation.index, mode, { continuationDate: continuation.date })) {
            return;
        } else {
            navigateTo(data.header || (chosen && chosen.status !== "writable") ? "overview" : "service", { mode });
        }
        if (previous && markerOf(previous) !== markerOf(data)) {
            setErrorNotificationMessage(INSERTION_REFRESH_NOTICE);
        } else if (sessionWrite && currentForm && !isSessionLocked(currentForm, sessionWrite) && !finalized) {
            setErrorNotificationMessage(ROW_REVIEW_NOTICE);
        }
    }, [findUncertainSlotRecovery, navigateTo, readSignedDraft, readSlotDrafts, replaceContext, replaceEdit, replaceRecoveryPrompt, showDay, token]);

    const isVerifiedScreen = screen === "service" || screen === "overview" || screen === "day" || screen === "done";
    const shouldRefreshContext = isVerifiedScreen && ctx !== null && (bundled || !ctx.termination);
    useLayoutEffect(() => {
        if (!shouldRefreshContext) return;

        let active = true;
        let midnightTimer: number;
        let midnightRecheckTimer: number;
        let cutoffTimer: number;
        let midnightRefreshPending = false;

        async function fetchContext() {
            const generation = contextGeneration.current;
            const controller = new AbortController();
            backgroundRead.current = controller;
            if (bundled) {
                await refreshBundle.current?.(controller.signal);
                return;
            }
            // A normal context load takes precedence, including while a link re-check is pending.
            const isCurrent = () => active && !closed.current && generation === contextGeneration.current;
            try {
                const { status, data } = await readOnce<TokenServiceRecordContext>(
                    "/context", (path, init, getTimeoutReason) => api(path, init, true, getTimeoutReason), isCurrent,
                    controller.signal,
                );
                if (!isCurrent()) return;
                if (status === 401 || status === 403) {
                    await redirectAfterAuthLoss("replace", null, isCurrent);
                    if (isCurrent()) active = false;
                } else if (data && currentContext.current) {
                    const current = currentContext.current;
                    if (markerOf(data) !== markerOf(current)) {
                        applyLoadedContext(data, "replace");
                    } else if (data.termination && !current.termination) {
                        active = false;
                        replaceContext({ ...current, termination: data.termination });
                    }
                }
            } catch {
                // Keep the current screen and let the next trigger retry.
            }
        }

        function refreshOnReturn() {
            // A reload after a write owns the stale context until its fresh copy commits.
            if (!active || closed.current || busyRef.current || pendingWrite.current || pendingSessionCheck.current
                || (bundled && pendingSessionWrite.current) || contextIsStale.current || refreshingContext.current) return;
            refreshingContext.current = fetchContext().finally(() => {
                refreshingContext.current = null;
                backgroundRead.current = null;
            });
        }

        function refreshWhenVisible() {
            if (document.visibilityState === "visible") refreshOnReturn();
        }

        async function refreshAtMidnight() {
            if (!active || closed.current || midnightRefreshPending) return;
            if (refreshingContext.current) {
                // The in-flight refresh can belong to a previous effect run.
                midnightRefreshPending = true;
                await refreshingContext.current;
                if (!midnightRefreshPending) return;
                midnightRefreshPending = false;
            }
            if (contextIsStale.current) {
                // The reload's answer can predate midnight, so keep this check until it commits.
                window.clearTimeout(midnightRecheckTimer);
                midnightRecheckTimer = window.setTimeout(() => { void refreshAtMidnight(); }, MIDNIGHT_RECHECK_DELAY_MS);
                return;
            }
            refreshOnReturn();
        }

        function scheduleMidnightRefresh() {
            const now = Date.now();
            const nextMidnight = (Math.floor((now + KST_OFFSET_MS) / DAY_MS) + 1) * DAY_MS - KST_OFFSET_MS;
            // Give the backend one second past the KST cutoff before checking.
            midnightTimer = window.setTimeout(() => {
                void refreshAtMidnight();
                scheduleMidnightRefresh();
            }, nextMidnight + 1000 - now);
        }

        function scheduleBundleCutoff() {
            if (!bundled || !closesAt) return;
            const remaining = Date.parse(closesAt) - Date.now();
            if (!Number.isFinite(remaining)) return;
            if (remaining > MAX_WINDOW_TIMER_MS) {
                cutoffTimer = window.setTimeout(scheduleBundleCutoff, MAX_WINDOW_TIMER_MS);
            } else if (remaining > 0) {
                cutoffTimer = window.setTimeout(() => { void refreshAtMidnight(); }, remaining + 1000);
            }
        }

        const timer = window.setInterval(refreshOnReturn, CONTEXT_REFRESH_INTERVAL_MS);
        scheduleMidnightRefresh();
        scheduleBundleCutoff();
        document.addEventListener("visibilitychange", refreshWhenVisible);
        window.addEventListener("focus", refreshOnReturn);
        return () => {
            active = false;
            backgroundRead.current?.abort();
            midnightRefreshPending = false;
            window.clearInterval(timer);
            window.clearTimeout(midnightTimer);
            window.clearTimeout(midnightRecheckTimer);
            window.clearTimeout(cutoffTimer);
            document.removeEventListener("visibilitychange", refreshWhenVisible);
            window.removeEventListener("focus", refreshOnReturn);
        };
    }, [api, applyLoadedContext, bundled, closesAt, redirectAfterAuthLoss, replaceContext, shouldRefreshContext]);

    // Branch calendar for this token. The access cookie only exists once the
    // context has loaded, so loading starts then (not on the first link check).
    const calendarYears = useMemo(() => serviceRecordCalendarYears(ctx), [ctx]);
    const fetchHolidayYear = useCallback(async (year: number): Promise<HolidayYearPayload> => {
        const res = await api(`/holidays?year=${year}`, {}, false);
        if (!res.ok) throw new Error(`holidays ${res.status}`);
        return res.json();
    }, [api]);
    const {
        calendar,
        ready: calendarReady,
        error: calendarError,
        retry: retryCalendar,
    } = useTokenBusinessDayCalendar({ enabled: ctx !== null, years: calendarYears, fetchYear: fetchHolidayYear });
    // The client's per-client service days (토/일/공휴일), when the context carries them. Every default
    // date and date-shift check runs on this calendar; a context without them behaves as before.
    const serviceDays = ctx?.serviceDays;
    const serviceCalendar = useMemo(
        () => (serviceDays ? calendar.withServiceDays(serviceDays) : calendar),
        [calendar, serviceDays],
    );
    const startRead = useCallback(() => {
        backgroundRead.current?.abort();
        contextGeneration.current += 1;
        return beginRead(readControl.current, () => mounted.current && !closed.current);
    }, []);

    const readBundleCases = useCallback(async (run: ReadRun) => {
        const result = await readWithRetry<unknown>("/cases", (path, init, timeout) => api(path, init, false, timeout), run);
        if (result.kind !== "ok") return result;
        const parsed = bundleCasesSchema.safeParse(result.data);
        if (!parsed.success) return { kind: "exhausted" } as const;
        return { kind: "ok", data: { ...parsed.data, cases: parsed.data.cases.sort((a, b) => a.rank - b.rank) } } as const;
    }, [api]);

    const readSelectedContext = useCallback((caseId: string | undefined, run: ReadRun) =>
        readWithRetry<TokenServiceRecordContext>(
            "/context", (path, init, timeout) => api(path, init, true, timeout, caseId), run,
        ), [api]);

    const loadContext = useCallback(async (
        historyMode: HistoryMode = "replace",
        { afterWrite = false, run, allowRecovery = true, historyTarget, continuation, sessionWrite }: {
            afterWrite?: boolean;
            run?: ReadRun;
            allowRecovery?: boolean;
            historyTarget?: WizardHistoryTarget;
            continuation?: { index: number; date: string };
            sessionWrite?: SessionWrite;
        } = {},
    ) => {
        if (closed.current) return null;
        if (afterWrite) contextIsStale.current = true;
        reloadingSessionWrite.current = afterWrite && !run ? sessionWrite : undefined;
        const readRun = run ?? startRead();
        const choice = selectedRef.current;
        const list = bundleRef.current;
        const result = await readSelectedContext(choice?.caseId, readRun);
        if (!readRun.isCurrent() || result.kind === "stopped") return null;
        reloadingSessionWrite.current = undefined;
        const sessionWriteFormIsCurrent = Boolean(sessionWrite && sessionWrite.edit === activeEdit.current);
        const mode = sessionWrite && !sessionWriteFormIsCurrent ? "replace" : historyMode;
        if (result.kind === "definitive") {
            const authLost = result.status === 401 || result.status === 403;
            if (bundled) {
                setBundle(null);
                setCaseSwitch(null);
                replaceContext(null);
                setMomSignature(null);
                setHeader({ deliveryType: "자연분만" });
                setCompletion(null);
                navigateTo("loading");
                if (allowRecovery && (authLost || result.status === 404)) {
                    await recoverCase.current?.(mode, readRun);
                } else {
                    navigateTo("load-failed", { failedLoad: { historyMode: mode, afterWrite, sessionWrite } });
                }
                return null;
            }
            if (afterWrite && authLost) {
                await redirectAfterAuthLoss(mode, null, readRun.isCurrent);
                return null;
            }
            replaceContext(null);
            navigateTo(authLost ? "phone" : "invalid", { mode });
            return null;
        }
        const data = result.kind === "ok" ? bindContext(result.data, bundled, list, choice) : null;
        if (!data) {
            navigateTo("load-failed", {
                failedLoad: { historyMode: mode, afterWrite, sessionWrite },
                keepForm: Boolean(sessionWrite),
            });
            return null;
        }
        failedLoad.current = { historyMode: mode, afterWrite: false };
        if (sessionWrite && !sessionWrite.deleting) {
            const target = sessionWrite.edit.form.target;
            const fence = readFence(target);
            if (fence?.state === "committed" && sameRow(fence.target, target)) saveFence(target, null);
        }
        applyLoadedContext(data, mode, sessionWrite, historyTarget, continuation);
        return { data, sessionWriteFormIsCurrent };
    }, [applyLoadedContext, bundled, navigateTo, readFence, readSelectedContext, redirectAfterAuthLoss, replaceContext, saveFence, startRead]);

    const selectAndLoad = useCallback(async (
        choice: ServiceRecordLinkCaseSummary,
        mode: HistoryMode,
        { run, historyTarget, continuation, allowRecovery }: {
            run?: ReadRun;
            historyTarget?: WizardHistoryTarget;
            continuation?: { index: number; date: string };
            allowRecovery?: boolean;
        } = {},
    ) => {
        const list = bundleRef.current;
        const allowed = list?.cases.find((item) => sameAssignment(item, choice));
        if (!list || !allowed) return;
        const load = run ?? startRead();
        contextIsStale.current = true;
        selectedRef.current = allowed;
        setSelected(allowed);
        pendingWrite.current = null;
        pendingSessionCheck.current = null;
        setAwaitingWriteCheck(false);
        rememberLastCase(list.draftScopeId, allowed);
        replaceContext(null);
        replaceEdit(null);
        setHeader({ deliveryType: "자연분만" });
        setMomSignature(null);
        setCaseSwitch(null);
        setCompletion(null);
        setCaseNotice(null);
        setErrorNotificationMessage(null);
        navigateTo("loading", { mode: "none" });
        try {
            await loadContext(mode, { run: load, historyTarget, continuation, allowRecovery });
        } finally {
            if (load.isCurrent()) contextIsStale.current = false;
        }
    }, [loadContext, navigateTo, replaceContext, replaceEdit, startRead]);

    const loadBundle = useCallback(async (
        mode: HistoryMode, run: ReadRun, { afterWrite = false, recovery = false } = {},
    ) => {
        const result = await readBundleCases(run);
        if (!run.isCurrent() || result.kind === "stopped") return;
        if (result.kind === "definitive" && (result.status === 401 || result.status === 403)) {
            if (recovery || bundleRef.current) await redirectAfterAuthLoss(mode, AUTH_LOST_PHONE_NOTICE, run.isCurrent);
            else navigateTo("phone", { mode });
            return;
        }
        if (result.kind !== "ok") {
            navigateTo("load-failed", { mode: "none", failedLoad: { historyMode: mode, afterWrite } });
            return;
        }
        const { data } = result;
        const preferred = bundleRef.current?.draftScopeId === data.draftScopeId ? selectedRef.current : readLastCase(data);
        publishBundle(data);
        const choice = pickBundleCase(data.cases, preferred);
        if (!choice) {
            showUnavailable();
            return;
        }
        await selectAndLoad(choice, mode, { run, allowRecovery: !recovery });
        if (recovery && run.isCurrent() && preferred && (!sameAssignment(choice, preferred)
            || ("status" in preferred && preferred.status !== choice.status))) {
            setCaseNotice("이전 기록지의 작성 권한이 변경됐어요. 현재 담당 기록지를 확인해 주세요.");
        }
    }, [navigateTo, publishBundle, readBundleCases, redirectAfterAuthLoss, selectAndLoad, showUnavailable]);

    useLayoutEffect(() => {
        recoverCase.current = (mode, run) => loadBundle(mode, run, { recovery: true });
    }, [loadBundle]);

    useLayoutEffect(() => {
        refreshBundle.current = async (signal) => {
            const chosen = selectedRef.current;
            const previous = bundleRef.current;
            const current = () => mounted.current && !closed.current && !signal.aborted
                && !busyRef.current && sameAssignment(selectedRef.current, chosen);
            if (!previous || !chosen || !current()) return;
            try {
                const listResponse = await readOnce<unknown>(
                    "/cases", (path, init, timeout) => api(path, init, false, timeout), current, signal,
                );
                if (!current()) return;
                if (listResponse.status === 401 || listResponse.status === 403) {
                    const authRun = startRead();
                    await redirectAfterAuthLoss("replace", AUTH_LOST_PHONE_NOTICE, authRun.isCurrent);
                    return;
                }
                const parsed = bundleCasesSchema.safeParse(listResponse.data);
                if (!parsed.success) return;
                const list = { ...parsed.data, cases: parsed.data.cases.sort((a, b) => a.rank - b.rank) };
                const sameScope = list.draftScopeId === previous.draftScopeId;
                const allowed = sameScope ? list.cases.find((item) => sameAssignment(item, chosen)) : undefined;
                publishBundle(list);
                if (!allowed || allowed.status !== chosen.status) {
                    const next = pickBundleCase(list.cases, allowed);
                    if (!next) {
                        showUnavailable();
                        return;
                    }
                    await selectAndLoad(next, "replace");
                    if (mounted.current && sameAssignment(selectedRef.current, next)) {
                        setCaseNotice("기록지 상태가 변경됐어요. 현재 작성할 수 있는 회차를 확인해 주세요.");
                    }
                    return;
                }

                selectedRef.current = allowed;
                setSelected(allowed);
                const fresh = await readOnce<TokenServiceRecordContext>(
                    "/context", (path, init, timeout) => api(path, init, true, timeout, allowed.caseId), current, signal,
                );
                if (!current()) return;
                if (fresh.status === 401 || fresh.status === 403 || fresh.status === 404) {
                    setBundle(null);
                    setCaseSwitch(null);
                    replaceContext(null);
                    setMomSignature(null);
                    replaceEdit(null);
                    setHeader({ deliveryType: "자연분만" });
                    setCompletion(null);
                    navigateTo("loading");
                    await loadBundle("replace", startRead(), { recovery: true });
                    return;
                }
                const data = bindContext(fresh.data, true, list, allowed);
                if (!data) return;
                const markerChanged = Boolean(ctx && markerOf(ctx) !== markerOf(data));
                const oldSession = ctx?.sessions.find((session) => session.sessionIndex === day);
                const newSession = data.sessions.find((session) => session.sessionIndex === day);
                const openedElsewhere = (screen === "service" && data.header)
                    || (screen === "day" && (newSession?.locked !== oldSession?.locked
                        || newSession?.updatedAt !== oldSession?.updatedAt
                        || (ctx && !sameVersion(sessionTarget(ctx, day), sessionTarget(data, day)))
                        || day > data.totalSessions || isRecordFinalizedStatus(data.recordStatus)));
                if (markerChanged || openedElsewhere) {
                    applyLoadedContext(data, "replace");
                    if (!markerChanged) setCaseNotice("다른 화면에서 저장된 변경사항을 불러왔어요.");
                    return;
                }
                replaceContext(data);
            } catch {
                // The write endpoints still verify access. Refresh on the next visibility or timer event.
            }
        };
    }, [api, applyLoadedContext, ctx, day, loadBundle, navigateTo, publishBundle,
        redirectAfterAuthLoss, replaceContext, replaceEdit, screen, selectAndLoad, showUnavailable, startRead]);

    // Validate the public link first, then restore a previously verified browser session.
    useEffect(() => {
        let alive = true;
        const control = readControl.current;
        async function open(options: FailedLoad) {
            if (!alive || !mounted.current) return;
            const { historyMode, afterWrite, sessionWrite } = options;
            const run = beginRead(control, () => alive && mounted.current && !closed.current);
            navigateTo("loading", { keepForm: Boolean(sessionWrite) });
            type LinkBody = { valid?: unknown; reason?: unknown } | null;
            const result = await readWithRetry<LinkBody>(
                "/link", (path, init, getTimeoutReason) => api(path, init, false, getTimeoutReason), run,
            );
            if (!run.isCurrent() || result.kind === "stopped") return;
            if (result.kind === "exhausted") {
                navigateTo("load-failed", { failedLoad: options, keepForm: Boolean(sessionWrite) });
                return;
            }
            const { data } = result;
            if (result.kind !== "ok" || data?.valid !== true) {
                if (bundled) clearBundle();
                setInvalidReason(data?.reason === "not_found" ? "not_found" : "unavailable");
                navigateTo("invalid", { mode: historyMode });
                return;
            }
            try {
                if (bundled && !sessionWrite) await loadBundle(historyMode, run, { afterWrite });
                else await loadContext(historyMode, { afterWrite, run, sessionWrite });
            } catch {
                if (run.isCurrent()) navigateTo("invalid", { mode: historyMode });
            }
        }
        // Manual retry uses the same open sequence for this effect's token and lifetime.
        openLink.current = open;
        void open({ historyMode: "replace", afterWrite: false });
        return () => {
            alive = false;
            openLink.current = null;
            control.generation++;
            if (control.abortOnSupersession) control.controller?.abort();
            control.cancelWait?.();
        };
    }, [api, bundled, clearBundle, loadBundle, loadContext, navigateTo, token]);

    const confirmLeavingSignature = useCallback((move: () => void) => {
        if (clientSignature) setCaseSwitch(() => move);
        else move();
    }, [clientSignature]);

    useEffect(() => {
        const handlePopState = () => {
            const pathToken = /^\/service-record\/([^/]+)\/?$/.exec(window.location.pathname)?.[1];
            if (closed.current || !pathToken || normalizeServiceRecordLinkToken(pathToken) !== token) return;
            if (changingSessions.current || (bundled && (busyRef.current || pendingWrite.current || pendingSessionCheck.current || pendingSessionWrite.current))) {
                writeWizardHistory(screen, "replace", day, pageIdx, activeKey(), activeEdit.current?.form);
                return;
            }
            if (!ctx || !canUseLocalContext(ctx)) return;
            const target = readWizardHistory();

            if (bundled) {
                const list = bundleRef.current;
                if (!target || !list) return;
                const targetKey = window.history.state?.serviceRecordCase;
                const allowed = list.cases.find((item) => caseDraftKey(list.draftScopeId, item) === targetKey);
                const current = selectedRef.current;
                const restoreCurrent = () => writeWizardHistory(screen, "replace", day, pageIdx, activeKey(), activeEdit.current?.form);
                if (!allowed || !current) {
                    restoreCurrent();
                    return;
                }
                if (!sameAssignment(current, allowed)) {
                    if (clientSignature) restoreCurrent();
                    confirmLeavingSignature(() => { void selectAndLoad(allowed, "replace", { historyTarget: target }); });
                    return;
                }
                if (target.screen === "day" && target.day === day && screen === "day"
                    && target.pageIdx !== undefined && current.status === "writable"
                    && target.marker === markerOf(ctx)
                    && target.signedRow === signedRecordIdentity(activeEdit.current?.form.session)) {
                    navigateTo("day", { day, pageIdx: Math.min(Math.max(target.pageIdx, 0), DAY_PAGES.length - 1) });
                    return;
                }
                if (clientSignature) restoreCurrent();
                confirmLeavingSignature(() => {
                    setMomSignature(null);
                    if (target.screen === "day" && target.day !== undefined
                        && showDay(ctx, target.day, "replace", { history: target })) return;
                    if (isCaseComplete(current)) {
                        navigateTo("done", { mode: "replace" });
                        return;
                    }
                    navigateTo(ctx.header || current.status !== "writable" ? "overview" : "service", { mode: "replace" });
                });
                return;
            }

            if (!target) return;
            if (target.screen === "phone") {
                if (ctx.header) navigateTo("overview", { mode: "replace" });
                else navigateTo("phone", { mode: "none" });
                return;
            }
            if (target.screen === "service" || target.screen === "overview") {
                navigateTo(ctx.header ? "overview" : "service", { mode: target.screen === "service" && ctx.header
                    || target.screen === "overview" && !ctx.header ? "replace" : "none" });
                return;
            }
            if (target.screen === "done") {
                navigateTo("done", { mode: "none" });
                return;
            }
            const marker = markerOf(ctx);
            const historyMarker = window.history.state?.serviceRecordInsertionMarker ?? null;
            if (!ctx.header || historyMarker !== marker || isRecordFinalizedStatus(ctx.recordStatus)
                || target.day === undefined || target.pageIdx === undefined) {
                navigateTo(ctx?.header ? "overview" : "service", { mode: "replace" });
                return;
            }
            const targetDay = Math.min(Math.max(target.day, 1), Math.max(ctx.totalSessions, 1));
            const session = ctx.sessions.find((row) => row.sessionIndex === targetDay);
            const isLockedSession = Boolean(session?.locked);
            const targetPageIdx = Math.min(Math.max(target.pageIdx, 0), DAY_PAGES.length - 1);
            if (!isLockedSession) {
                const submitted = new Set(ctx.sessions.filter((row) => row.locked).map((row) => row.sessionIndex));
                if (!openSessionIndexes(submitted, ctx.totalSessions).includes(targetDay)) {
                    navigateTo("overview", { mode: "replace" });
                    return;
                }
            }
            const current = activeEdit.current;
            const targetForm = makeSessionForm(targetDay, ctx, isLockedSession);
            let recovery: { form: SessionForm; stored?: StoredSessionDraft } | undefined;
            if (current && current.form.editing === isLockedSession && sameRow(current.form.target, targetForm.target)) {
                replaceEdit({ ...current, form: { ...current.form } });
                setMomSignature(null);
            } else {
                const stored = readSlotDrafts(draftStorageKey(token, marker, ctx.selection?.draftKey))?.drafts?.[targetDay];
                const cached = signedHistoryEdits.current.get(targetDay);
                const historyEdit = isLockedSession && cached?.form.marker === marker
                    && sameSignedRecord(cached.form.session, session)
                    && (window.history.state?.serviceRecordSignedRow ?? null) === signedRecordIdentity(session)
                    ? cached : undefined;
                const origin = activateForm(targetDay, ctx, isLockedSession, isLockedSession ? undefined : stored, historyEdit);
                if (!historyEdit) recovery = { form: origin, stored };
            }
            navigateTo("day", {
                mode: "none",
                day: targetDay,
                pageIdx: targetPageIdx,
            });
            if (recovery) openRecoveryPrompt(recovery.form, ctx, recovery.stored);
        };

        window.addEventListener("popstate", handlePopState);
        return () => window.removeEventListener("popstate", handlePopState);
    }, [activeKey, activateForm, bundled, canUseLocalContext, clientSignature, confirmLeavingSignature, ctx, day, navigateTo,
        openRecoveryPrompt, pageIdx, readSlotDrafts, replaceEdit, screen, selectAndLoad, showDay, token]);

    useEffect(() => {
        if (!bundled || (!draftWarning && !clientSignature && !busy && !awaitingWriteCheck && !sessionWrite)) return;
        const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = "";
        };
        window.addEventListener("beforeunload", warnBeforeLeaving);
        return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
    }, [awaitingWriteCheck, bundled, busy, clientSignature, draftWarning, sessionWrite]);

    const lockedDays = useMemo(() => new Set((ctx?.sessions ?? []).filter((s) => s.locked).map((s) => s.sessionIndex)), [ctx]);
    const openDays = useCallback(() => openSessionIndexes(lockedDays, ctx?.totalSessions ?? 0), [lockedDays, ctx?.totalSessions]);
    const nextOpenDay = useCallback(() => {
        let d = 1;
        while (lockedDays.has(d)) d++;
        return d;
    }, [lockedDays]);
    const defaultDate = useCallback(
        (index: number) => ctx?.sessions.find((row) => row.sessionIndex === index)?.serviceDate.slice(0, 10) ?? "",
        [ctx],
    );
    /**
     * Recheck the link before asking a caregiver whose access was refused to verify again.
     * The browser draft survives re-verification.
     * Returns true when the response was an auth refusal, so the caller stops without an error notification.
     */
    async function handleAuthLost(status: number): Promise<boolean> {
        if (status !== 401 && status !== 403 && !(bundled && status === 404)) return false;
        contextGeneration.current += 1;
        contextIsStale.current = true;
        replaceEdit(null);
        setDateSheetOpen(false);
        setSubmitConfirmation(null);
        setDeleteConfirmation(null);
        setErrorNotificationMessage(null);
        if (bundled) {
            pendingWrite.current = null;
            pendingSessionCheck.current = null;
            setAwaitingWriteCheck(false);
            setBundle(null);
            replaceContext(null);
            replaceEdit(null);
            setHeader({ deliveryType: "자연분만" });
            setMomSignature(null);
            setCompletion(null);
            navigateTo("loading");
            await loadBundle("replace", startRead(), { recovery: true });
        } else {
            void redirectAfterAuthLoss("replace", AUTH_LOST_PHONE_NOTICE);
        }
        return true;
    }

    function beginBusy(): boolean {
        if (busyRef.current || closed.current) return false;
        busyRef.current = true;
        if (bundled) backgroundRead.current?.abort();
        setBusy(true);
        return true;
    }

    function finishBusy() {
        busyRef.current = false;
        if (mounted.current) setBusy(false);
    }

    function changeCase(caseId: string) {
        if (pendingWrite.current || pendingSessionCheck.current || pendingSessionWrite.current || busyRef.current || caseId === selectedRef.current?.caseId) return;
        const target = bundleRef.current?.cases.find((item) => item.caseId === caseId);
        if (!target) return;
        confirmLeavingSignature(() => { void selectAndLoad(target, "push"); });
    }

    async function refreshAfterInsertionConflict() {
        contextIsStale.current = true;
        navigateTo("loading");
        if (await loadContext("replace")) setErrorNotificationMessage(INSERTION_REFRESH_NOTICE);
    }
    async function submitPhone() {
        if (phone.replace(/\D/g, "").length < 10) { setPhoneError("휴대폰 번호를 입력해 주세요."); return; }
        if (!beginBusy()) return;
        setPhoneError(null); setPhoneFieldError(null);
        try {
            const res = await api("/verify", {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }),
            });
            if (!res.ok) throw new Error(`Phone verification failed with status ${res.status}`);
            const data = await res.json();
            if (!mounted.current || closed.current) return;
            if (data?.ok === true) {
                setPhoneNotice(null);
                if (bundled) {
                    setPhone("");
                    await loadBundle("push", startRead());
                } else await loadContext("push");
            } else {
                const unavailable = await recheckLinkUnavailable();
                if (!mounted.current || closed.current) return;
                if (unavailable) {
                    showUnavailable();
                    return;
                }
                // The mismatch belongs to the phone field, so it shows in that field's message slot.
                setPhoneFieldError("휴대폰 번호가 일치하지 않아요");
            }
        } catch {
            if (!closed.current) setPhoneError("확인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.");
        } finally { finishBusy(); }
    }
    function handlePhoneChange(value: string) {
        setPhoneFieldError(null);
        const digits = value.replace(/\D/g, "").slice(0, 11);
        if (digits.length <= 3) setPhone(digits);
        else if (digits.length <= 7) setPhone(`${digits.slice(0, 3)}-${digits.slice(3)}`);
        else {
            const middleEnd = digits.length === 10 ? 6 : 7;
            setPhone(`${digits.slice(0, 3)}-${digits.slice(3, middleEnd)}-${digits.slice(middleEnd)}`);
        }
    }
    const persistSessionDraft = useCallback((edit: SessionEdit, pageIdx: number) => {
        if (isSessionLocked(edit.form, pendingSessionWrite.current)) return;
        const { day, marker, target } = edit.form;
        const key = draftStorageKey(token, marker, target.draftScope);
        const stored = readSlotDrafts(key);
        const previous = stored?.drafts?.[day];
        if (previous?.target && !sameRow(previous.target, target)) {
            saveSlotDrafts(isolatedDraftKey(key, previous.target), { drafts: { [day]: previous } });
        }
        const sessionDraft = {
            pageIdx, draft: edit.draft, revision: edit.draftRevision, baseline: edit.baseline, target,
            review: edit.review,
            ...(edit.recovering || canRecoverSlotDraft(stored?.drafts?.[day], target) ? { recoverable: true } : {}),
        };
        saveSlotDrafts(key, { header, drafts: { ...stored?.drafts, [day]: sessionDraft } });
    }, [header, readSlotDrafts, saveSlotDrafts, token]);

    useLayoutEffect(() => {
        if (bundled && selectedRef.current?.status !== "writable") return;
        if (screen === "service" && ctx && !contextIsStale.current && ctx === currentContext.current) {
            const key = draftStorageKey(token, markerOf(ctx), ctx.selection?.draftKey);
            saveSlotDrafts(key, { ...readSlotDrafts(key), header });
            return;
        }
        const current = activeEdit.current;
        if (screen === "day" && current && current.form === form && (!editing || current.recovering)) {
            // Do not replace an isolated draft just by opening its replacement.
            const stored = readSlotDrafts(draftStorageKey(token, form.marker, form.target.draftScope))?.drafts?.[form.day];
            if (stored?.target && !sameRow(stored.target, form.target) && current.draftRevision === 0) return;
            persistSessionDraft(current, pageIdx);
        }
    }, [bundled, ctx, editing, form, header, pageIdx, persistSessionDraft, readSlotDrafts, saveSlotDrafts, screen, token]);

    async function reconcileBundleWrite(write: BundleWrite): Promise<void> {
        const chosen = selectedRef.current;
        if (!chosen) return;
        const run = startRead();
        pendingWrite.current = write;
        setAwaitingWriteCheck(true);
        setSubmitConfirmation(null);
        setDeleteConfirmation(null);
        const result = await readSelectedContext(chosen.caseId, run);
        if (!run.isCurrent()) return;
        if (result.kind === "definitive"
            && await handleAuthLost(result.status)) return;
        const data = result.kind === "ok" ? bindContext(result.data, true, bundleRef.current, chosen) : null;
        if (!data) {
            setErrorNotificationMessage("연결을 확인한 뒤 저장 결과를 다시 확인해 주세요. 입력한 내용은 남아 있어요.");
            return;
        }
        const outcome = write.result(data);
        if (outcome === "unchanged" && write.acknowledged) {
            setErrorNotificationMessage("서버에서 아직 저장 결과를 확인하지 못했어요. 잠시 후 다시 확인해 주세요.");
            return;
        }
        pendingWrite.current = null;
        pendingSessionCheck.current = null;
        setAwaitingWriteCheck(false);
        if (outcome === "unchanged") {
            setErrorNotificationMessage("저장된 기록을 찾지 못했어요. 입력 내용을 확인한 뒤 다시 시도해 주세요.");
            return;
        }
        if (outcome === "conflict") {
            applyLoadedContext(data, "replace");
            setErrorNotificationMessage("이미 저장된 기록이 있어요. 제공기록표에서 확인해 주세요.");
            return;
        }

        const key = draftStorageKey(token, markerOf(data), data.selection?.draftKey);
        const stored = readSlotDrafts(key);
        saveSlotDrafts(key, stored?.drafts ? { drafts: stored.drafts } : null);
        applyLoadedContext(data, write.mode);
    }

    async function confirmBundleSubmission(
        data: TokenServiceRecordContext, target: SessionTarget, submittedDate: string,
    ) {
        const chosen = selectedRef.current;
        const confirmedRow = data.sessions.find((row) => row.sessionIndex === target.day);
        if (!chosen || !confirmedRow?.locked || confirmedRow.serviceDate.slice(0, 10) !== submittedDate
            || !sameSlot(target, sessionTarget(data, target.day))
            || (target.rowId && target.rowId !== recordIdentity(confirmedRow))) return;
        const run = startRead();
        const summaries = await readBundleCases(run);
        if (!run.isCurrent()) return;
        if (summaries.kind === "definitive"
            && await handleAuthLost(summaries.status)) return;
        if (summaries.kind !== "ok") {
            setCaseNotice("제출을 확인했어요. 다른 아기의 기록은 해당 탭에서 확인해 주세요.");
            return;
        }
        const sameScope = summaries.data.draftScopeId === bundleRef.current?.draftScopeId;
        publishBundle(summaries.data);
        const confirmed = sameScope ? summaries.data.cases.find((item) => sameAssignment(item, chosen)) : undefined;
        if (!confirmed) {
            const next = pickBundleCase(summaries.data.cases);
            if (next) await selectAndLoad(next, "replace");
            else showUnavailable();
            return;
        }
        selectedRef.current = confirmed;
        setSelected(confirmed);
        const continuation = getCaseContinuation(summaries.data.cases, confirmed, submittedDate);
        if (continuation) {
            setCompletion({
                label: caregiverBundleBabyLabel(confirmed),
                day: target.day,
                date: submittedDate,
                continuation,
            });
        } else {
            setCaseNotice(`${caregiverBundleBabyLabel(confirmed)} ${target.day}회차 제출을 확인했어요.`);
        }
    }

    async function retryBundleWriteCheck() {
        const write = pendingWrite.current;
        const checkSession = pendingSessionCheck.current;
        if ((!write && !checkSession) || !beginBusy()) return;
        setErrorNotificationMessage(null);
        try {
            if (write) await reconcileBundleWrite(write);
            else await checkSession?.();
        } finally {
            finishBusy();
        }
    }

    async function saveHeader() {
        if (bundled && pendingWrite.current) return retryBundleWriteCheck();
        if (!ctx || ctx !== currentContext.current || pendingSessionWrite.current || !matchesContext(markerOf(ctx))
            || (bundled && (selectedRef.current?.status !== "writable" || ctx.selection?.draftKey !== activeKey()))
            || !beginBusy()) return;
        const key = draftStorageKey(token, markerOf(ctx), ctx.selection?.draftKey);
        try {
            const check: BundleWrite["result"] = (data) => {
                if (!data.header) return "unchanged";
                return SERVICE_RECORD_HEADER_KEYS.every((key) => String(data.header?.[key] ?? "") === (header[key] ?? ""))
                    ? "confirmed" : "conflict";
            };
            const request = { method: "PUT", body: JSON.stringify(header) };
            let response: Response;
            try {
                response = await writeHeader(request, ctx.selection?.caseId);
            } catch {
                if (bundled && mounted.current && !closed.current) {
                    await reconcileBundleWrite({ mode: "replace", acknowledged: false, result: check });
                } else if (mounted.current && !closed.current) {
                    setErrorNotificationMessage("저장됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 저장해 주세요.");
                }
                return;
            }
            if (!mounted.current || closed.current) return;
            if (bundled && (response.ok || isTransientReadStatus(response.status) || response.status === 409)) {
                await reconcileBundleWrite({ mode: "replace", acknowledged: response.ok, result: check });
                return;
            }
            if (!response.ok) {
                if (await handleAuthLost(response.status)) return;
                const body: unknown = await response.json().catch(() => ({}));
                if (!mounted.current || closed.current) return;
                setErrorNotificationMessage(problemMessage(response.status, body, "기본정보 저장에 실패했어요."));
                return;
            }
            saveSlotDrafts(key, null);
            await loadContext("replace", { afterWrite: true });
        } finally { finishBusy(); }
    }

    function openDay(index: number, editExisting = false) {
        if (!ctx || !canUseLocalContext(ctx) || (bundled && (busyRef.current || pendingSessionWrite.current
            || pendingSessionCheck.current || pendingWrite.current))) return;
        showDay(ctx, index, "push", { editExisting });
    }

    function persistSignedEdit(edit: SessionEdit, recovered?: StoredSignedDraft) {
        const { form, review, signedChanges } = edit;
        signedHistoryEdits.current.set(form.day, edit);
        const key = signedDraftKey(token, form.session, form.target.draftScope);
        if (!key || !signedChanges) return false;
        return Boolean(saveSignedDraft(key, {
            marker: form.marker, revision: edit.draftRevision, draft: signedChanges, review,
            baseline: review ? review.baseline : recovered?.baseline ?? edit.baseline,
            target: review?.target ?? recovered?.target ?? form.target,
        }));
    }

    function eraseSlotDraft(key: string, day: number) {
        const stored = readSlotDrafts(key);
        const drafts = { ...stored?.drafts };
        delete drafts[day];
        saveSlotDrafts(key, Object.keys(drafts).length ? { header: stored?.header, drafts } : null);
    }

    function restoreDraft(prompt: RecoveryPrompt) {
        if (activeRecovery.current !== prompt) return;
        const { form: origin } = prompt;
        const current = activeEdit.current;
        if (!current || !canEditLocalForm(origin) || !ctx || isRecordFinalizedStatus(ctx.recordStatus)) return;
        const slotKey = draftStorageKey(token, origin.marker, origin.target.draftScope);
        const slotDraft = readSlotDrafts(slotKey)?.drafts?.[origin.day];
        const signedDraft = readSignedDraft(origin.session, origin.target);
        replaceRecoveryPrompt(null);
        const saved = signedDraft ?? (canRecoverSlotDraft(slotDraft, origin.target) ? slotDraft : undefined);
        if (!saved) return;
        const changes = signedDraft ? saved.draft : changedDraftFields(
            initializeDraft(origin.day, ctx, saved), current.baseline,
        );
        const baseline = saved.baseline;
        const needsReview = Boolean(current.review)
            || (baseline ? hasDraftConflict(changes, baseline, current.baseline) : signedDraft !== null);
        const review = saved.review ?? (needsReview ? {
            target: saved.target ?? current.review?.target ?? origin.target, baseline, draft: { ...baseline, ...changes },
        } : undefined);
        nextRevision.current = Math.max(nextRevision.current, saved.revision ?? 0) + 1;
        const signed = Boolean(signedDraftKey(token, origin.session, origin.target.draftScope));
        const restored: SessionEdit = {
            ...current, draftRevision: nextRevision.current,
            review,
            recovering: !signed, signedChanges: signed ? changes : undefined,
            draft: initializeDraft(origin.day, ctx, { draft: changes }),
        };
        if (signed) {
            const persisted = persistSignedEdit(restored, signedDraft ?? undefined);
            if (!signedDraft && persisted) eraseSlotDraft(slotKey, origin.day);
        } else {
            persistSessionDraft(restored, pageIdx);
            signedHistoryEdits.current.set(origin.day, restored);
        }
        replaceEdit(restored);
        if (review) setErrorNotificationMessage(ROW_REVIEW_NOTICE);
    }

    function beginSessionWrite(edit: SessionEdit, deleting = false): SessionWrite {
        const { day, marker, target } = edit.form;
        const storedDraft = readSlotDrafts(draftStorageKey(token, marker, target.draftScope))?.drafts?.[day];
        const signedDraft = readSignedDraft(edit.form.session, target);
        const write: SessionWrite = { edit, deleting, storedDraft, signedDraft };
        pendingSessionWrite.current = write;
        // Also guard stale field and confirmation callbacks before React renders the disabled controls.
        setSessionWrite(write);
        if (bundled) backgroundRead.current?.abort();
        setDateSheetOpen(false);
        return write;
    }

    function endSessionWrite(write: SessionWrite) {
        if (pendingSessionWrite.current !== write) return;
        pendingSessionWrite.current = null;
        if (!mounted.current) return;
        const current = activeEdit.current;
        if (!contextIsStale.current && current && isSessionLocked(current.form, write)) {
            replaceEdit({ ...current, form: { ...current.form } });
        }
        setSessionWrite(null);
        setSubmitConfirmation(null);
        setDeleteConfirmation(null);
    }

    function isWriteFormCurrent(write: SessionWrite): boolean {
        const origin = activeEdit.current?.form;
        return Boolean(origin && isSessionLocked(origin, write) && sameSlot(origin.target, write.edit.form.target)
            && matchesContext(origin.marker));
    }

    function retireSubmittedDraft(write: SessionWrite) {
        const { form: origin, signedChanges, draftRevision } = write.edit;
        const slotKey = draftStorageKey(token, origin.marker, origin.target.draftScope);
        const latestSlot = readSlotDrafts(slotKey)?.drafts?.[origin.day];
        if ((!origin.editing || write.edit.recovering || write.deleting)
            && latestSlot && isCoveredDraft(latestSlot, write.storedDraft)
            && (!latestSlot.target || sameRow(latestSlot.target, origin.target))) {
            eraseSlotDraft(slotKey, origin.day);
        }
        const signedKey = signedDraftKey(token, origin.session, origin.target.draftScope);
        const latest = readSignedDraft(origin.session, origin.target);
        const covered = write.signedDraft;
        if (signedKey && latest && covered && latest.revision === covered.revision && latest.marker === covered.marker
            && (write.deleting || (signedChanges && latest.revision === draftRevision && latest.marker === origin.marker))) {
            saveSignedDraft(signedKey, null);
        }
        const cached = signedHistoryEdits.current.get(origin.day);
        if (cached && sameRow(cached.form.target, origin.target)) signedHistoryEdits.current.delete(origin.day);
    }

    function notifyWriteFailure(write: SessionWrite, message: string) {
        if (isWriteFormCurrent(write)) setErrorNotificationMessage(message);
    }

    async function refreshCommittedWrite(
        write: SessionWrite, generation: number, keepDraft = false, reconciled?: TokenServiceRecordContext, submittedDate?: string,
    ) {
        const { day, marker, editing: wasEditing } = write.edit.form;
        if (!mounted.current || closed.current) return;
        if (!keepDraft) retireSubmittedDraft(write);
        if (!matchesContext(marker, generation)) return;
        const active = activeEdit.current;
        const formIsCurrent = active === write.edit || Boolean(bundled && active && sameVersion(active.form.target, write.edit.form.target));
        setSubmitConfirmation(null);
        setDeleteConfirmation(null);
        const mode = formIsCurrent ? "push" : "replace";
        let fresh = reconciled;
        if (reconciled) {
            contextGeneration.current += 1;
            saveFence(write.edit.form.target, null);
            applyLoadedContext(reconciled, mode, write);
        } else {
            const result = await loadContext(mode, { afterWrite: true, sessionWrite: write });
            if (!result?.sessionWriteFormIsCurrent) return;
            fresh = result.data;
        }
        if (!formIsCurrent || !matchesContext(marker)) return;
        if (write.deleting) {
            toast({ variant: "success", title: `${day}회차 기록을 삭제했어요` });
        } else if (wasEditing) {
            const refreshedGeneration = contextGeneration.current;
            toast({
                variant: "success",
                title: `${day}회차 수정이 저장됐어요`,
                action: (
                    <ToastAction onClick={() => {
                        if (!activeEdit.current && matchesContext(marker, refreshedGeneration)) openDayRef.current(day, true);
                    }}>
                        기록 보기
                    </ToastAction>
                ),
            });
        } else if (bundled && submittedDate && fresh) {
            await confirmBundleSubmission(fresh, write.edit.form.target, submittedDate);
        }
    }

    async function readBeforeRetry(caseId?: string) {
        return requestWithDeadline(READ_ATTEMPT_TIMEOUT_MS, async (signal, timeoutReason) => {
            const res = await api("/context", { signal }, true, timeoutReason, caseId);
            if (signal.aborted || !res.ok) return { res, data: null };
            const data: unknown = await res.json();
            return { res, data: bindContext(isTokenContext(data) ? data : null, bundled, bundleRef.current, selectedRef.current) };
        });
    }

    async function requestSessionWrite(path: string, request: RequestInit, caseId?: string) {
        let response: Response | undefined;
        try {
            return await requestWithDeadline(WRITE_DEADLINE_MS, async (signal, timeoutReason) => {
                const res = await api(path, { ...request, signal }, true, timeoutReason, caseId);
                if (signal.aborted) return null;
                response = res;
                // The status establishes a commit. A missing or stalled success body cannot make it retryable.
                if (res.ok || res.status >= 500 || res.status === 408 || res.status === 401 || res.status === 403) {
                    void res.body?.cancel().catch(() => {});
                    return { res, body: null };
                }
                const body: unknown = await res.json().catch(() => null);
                return { res, body };
            });
        } catch {
            // Known rejection statuses still send no writes when the problem body stalls.
            return response ? { res: response, body: null } : null;
        }
    }

    async function submitDay(intent: SubmitIntent | null) {
        const current = activeEdit.current;
        const origin = intent?.form ?? null;
        if (!current || !intent || submitIntent.current !== intent || !canMutate(origin) || current.review
            || pendingSessionCheck.current) return;
        submitIntent.current = null;
        const { day: submittedDay, marker, target } = origin;
        const caseId = bundled ? target.caseId ?? undefined : undefined;
        const generation = contextGeneration.current;
        const storedFence = readFence(target);
        const previous = storedFence && sameRow(storedFence.target, target) ? storedFence : null;
        const requestTarget = previous?.target ?? target;
        const headers = writeHeaders(requestTarget);
        if (!headers || previous?.state === "conflict") {
            setSubmitConfirmation(null);
            setErrorNotificationMessage(ROW_RELOAD_NOTICE);
            return;
        }
        const { draft } = current;
        const body: SubmissionBody = {
            serviceDate: (draft["_date"] as string) || defaultDate(submittedDay),
            answers: Object.fromEntries(Object.entries(draft).filter(([key]) => !key.startsWith("_"))),
            etcService: (draft["etcService"] as string) ?? undefined,
            notes: (draft["notes"] as string) ?? undefined,
            paymentConfirmed: Boolean(draft["paymentConfirmed"]),
            momApproval: MOM_APPROVAL_APPROVED,
            ...(!origin.session?.clientSignature && clientSignature ? { clientSignature } : {}),
        };
        const request = { method: "POST", headers, body: JSON.stringify(body) };
        const captured: SubmissionBody = JSON.parse(request.body);
        const write = beginSessionWrite(current);
        try {
            if (previous) {
                const check = await readBeforeRetry(caseId).catch(() => null);
                if (!matchesContext(marker, generation) || (check && await handleAuthLost(check.res.status))) return;
                const fresh = check?.data;
                if (!fresh) {
                    notifyWriteFailure(write, previous.state === "committed" ? ROW_REVIEW_NOTICE : RESPONSE_UNKNOWN_NOTICE);
                    return;
                }
                const row = fresh.sessions.find((entry) => entry.sessionIndex === submittedDay);
                const saved = previous.bodies?.find((attempt) =>
                    matchesSavedSubmission(requestTarget, row, fresh, attempt, origin.session));
                if (saved) {
                    saveFence(requestTarget, { target: requestTarget, state: "committed" });
                    const laterChanges = changedDraftFields(
                        { ...captured.answers, _date: captured.serviceDate },
                        { ...saved.answers, _date: saved.serviceDate },
                    );
                    const recoveryKey = Object.keys(laterChanges).length > 0 ? signedDraftKey(token, row, target.draftScope) : null;
                    if (recoveryKey) {
                        retireSubmittedDraft(write);
                        saveSignedDraft(recoveryKey, {
                            marker, revision: current.draftRevision, draft: laterChanges,
                            baseline: initializeDraft(submittedDay, fresh), target: sessionTarget(fresh, submittedDay),
                        });
                    }
                    const notify = recoveryKey !== null && isWriteFormCurrent(write);
                    await refreshCommittedWrite(write, generation, recoveryKey !== null, fresh, body.serviceDate);
                    if (notify && matchesContext(marker)) {
                        setErrorNotificationMessage("앞선 제출이 저장됐어요. 이후 입력한 내용은 이 탭에 남아 있어요. 저장된 기록을 확인해 주세요.");
                    }
                    return;
                }
                if (previous.state === "committed") {
                    // A confirmed response followed by an authoritative read completes even a signed no-op.
                    await refreshCommittedWrite(write, generation, true, fresh);
                    return;
                }
                const latestTarget = sessionTarget(fresh, submittedDay);
                if (!origin.editing && findUncertainSlotRecovery(row, latestTarget, write.storedDraft)) {
                    // The changed payload cannot confirm the submission. Keep its baseline for explicit recovery.
                    const formIsCurrent = isWriteFormCurrent(write);
                    contextGeneration.current += 1;
                    applyLoadedContext(fresh, formIsCurrent ? "push" : "replace", write);
                    if (formIsCurrent) setErrorNotificationMessage(ROW_REVIEW_NOTICE);
                    return;
                }
                if (!sameVersion(requestTarget, latestTarget)) {
                    saveFence(requestTarget, { target: requestTarget, state: "conflict" });
                    if (isWriteFormCurrent(write)) {
                        const latest = makeSessionForm(submittedDay, fresh, origin.editing);
                        if (sameRow(requestTarget, latest.target) && Boolean(latest.session?.locked) === origin.editing) {
                            replaceContext(fresh);
                            replaceEdit({
                                ...current, form: latest,
                                review: { target: requestTarget, baseline: current.baseline, draft: current.draft },
                            });
                            setMomSignature(null);
                        }
                        setErrorNotificationMessage(markerOf(fresh) === marker ? ROW_REVIEW_NOTICE : INSERTION_REFRESH_NOTICE);
                    }
                    return;
                }
                if (!requestTarget.versioned) {
                    notifyWriteFailure(write, LEGACY_RETRY_NOTICE);
                    return;
                }
            }
            const firstSubmitBaseline = !origin.editing && requestTarget.rowId ? {
                ...captured.answers, _date: captured.serviceDate,
                notes: captured.notes?.trim() ?? "", etcService: captured.etcService?.trim() ?? "",
            } : undefined;
            const unknown: SubmissionFence = {
                target: requestTarget, state: "unknown", bodies: [...(previous?.bodies ?? []), captured],
                // Differing attempts do not establish which payload the server used.
                firstSubmitBaseline: !previous || sameValue(previous.firstSubmitBaseline, firstSubmitBaseline)
                    ? firstSubmitBaseline : undefined,
            };
            saveFence(requestTarget, unknown);
            const result = await requestSessionWrite(`/sessions/${submittedDay}/submit`, request, caseId);
            if (!mounted.current || closed.current) return;
            if (!result || result.res.status >= 500 || result.res.status === 408) {
                if (!bundled) {
                    notifyWriteFailure(write, RESPONSE_UNKNOWN_NOTICE);
                    return;
                }
                const checkSubmission = async () => {
                    const check = await readBeforeRetry(caseId).catch(() => null);
                    if (!matchesContext(marker, generation) || (check && await handleAuthLost(check.res.status))) return;
                    const fresh = check?.data;
                    if (!fresh) {
                        setErrorNotificationMessage(RESPONSE_UNKNOWN_NOTICE);
                        return;
                    }
                    pendingSessionCheck.current = null;
                    setAwaitingWriteCheck(false);
                    const row = fresh.sessions.find((entry) => entry.sessionIndex === submittedDay);
                    const latestTarget = sessionTarget(fresh, submittedDay);
                    const saved = matchesSavedSubmission(requestTarget, row, fresh, captured, origin.session)
                        // Legacy contexts can omit row IDs. Only a newly locked row with this attempt's signature confirms it.
                        || (!requestTarget.versioned && !origin.editing && row?.locked && Boolean(captured.clientSignature)
                            && row.clientSignature === captured.clientSignature && row.serviceDate.slice(0, 10) === captured.serviceDate
                            && sameSlot(requestTarget, latestTarget));
                    if (saved) {
                        saveFence(requestTarget, { target: requestTarget, state: "committed" });
                        await refreshCommittedWrite(write, generation, false, fresh, captured.serviceDate);
                    } else if (!sameVersion(requestTarget, latestTarget)) {
                        // Keep the original baseline for explicit recovery of an eligible first submission.
                        if (origin.editing || !findUncertainSlotRecovery(row, latestTarget, write.storedDraft)) {
                            saveFence(requestTarget, { target: requestTarget, state: "conflict" });
                        }
                        applyLoadedContext(fresh, "replace", write);
                        if (markerOf(fresh) === marker) setErrorNotificationMessage(ROW_REVIEW_NOTICE);
                    } else {
                        setErrorNotificationMessage(RESPONSE_UNKNOWN_NOTICE);
                    }
                };
                pendingSessionCheck.current = checkSubmission;
                setAwaitingWriteCheck(true);
                await checkSubmission();
                return;
            }
            const { res, body: error } = result;
            if (res.ok) {
                saveFence(requestTarget, { target: requestTarget, state: "committed" });
                await refreshCommittedWrite(write, generation, false, undefined, captured.serviceDate);
                return;
            }
            const rowConflict = requestConflict(res.status, error, "/rowVersion");
            const insertionConflict = requestConflict(res.status, error, "/insertionMarker");
            saveFence(requestTarget, rowConflict || insertionConflict ? { target: requestTarget, state: "conflict" } : previous);
            if (insertionConflict && matchesContext(marker, generation)) {
                await refreshAfterInsertionConflict();
                return;
            }
            if (!isWriteFormCurrent(write) || await handleAuthLost(res.status)) return;
            const normalized = normalizeApiError(
                { response: { status: res.status, data: error } }, { locale: "ko-KR", operation: "mutation" },
            );
            const code = problemCode(normalized, error);
            if (rowConflict) {
                setErrorNotificationMessage(ROW_RELOAD_NOTICE);
            } else if (code === "CLIENT_SIGNATURE_REQUIRED") {
                setErrorNotificationMessage("산모 서명이 필요합니다.");
            } else if (
                res.status === 400 && code === "VALIDATION_FAILED"
                && error && typeof error === "object" && "errors" in error && Array.isArray(error.errors)
                && error.errors.some((item: unknown) => item && typeof item === "object"
                    && "pointer" in item && item.pointer === "/serviceDate")
            ) {
                if (!origin.editing) navigateTo("day", { mode: "replace", day: submittedDay, pageIdx: 0 });
                setServiceDateError(serviceDateErrorMessage("serviceDateReason" in error ? error.serviceDateReason : undefined));
            } else if (code === "REQUEST_CONFLICT") {
                setErrorNotificationMessage("이미 처리되었거나 수정할 수 없는 상태예요.");
            } else {
                setErrorNotificationMessage(normalized.verified ? normalized.message : "제출에 실패했어요.");
            }
        } finally {
            endSessionWrite(write);
        }
    }

    async function deleteSession(intent: SubmitIntent | null) {
        const current = activeEdit.current;
        const origin = intent?.form ?? null;
        if (!current || !intent || deleteIntent.current !== intent || !canMutate(origin) || !origin.session) return;
        deleteIntent.current = null;
        const { day: deletedDay, target } = origin;
        const fence = readFence(target);
        const headers = writeHeaders(target);
        if (!headers || current.review || (fence && sameRow(fence.target, target))) {
            setDeleteConfirmation(null);
            setErrorNotificationMessage(ROW_REVIEW_NOTICE);
            return;
        }
        const generation = contextGeneration.current;
        const write = beginSessionWrite(current, true);
        try {
            const result = await requestSessionWrite(
                `/sessions/${deletedDay}`, { method: "DELETE", headers }, bundled ? target.caseId ?? undefined : undefined,
            );
            if (!result || (bundled && (result.res.status >= 500 || result.res.status === 408))) {
                const message = "삭제됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.";
                if (!bundled) {
                    notifyWriteFailure(write, message);
                    return;
                }
                const checkDeletion = async () => {
                    const check = await readBeforeRetry(target.caseId ?? undefined).catch(() => null);
                    if (!matchesContext(origin.marker, generation) || (check && await handleAuthLost(check.res.status))) return;
                    const fresh = check?.data;
                    if (!fresh) {
                        setErrorNotificationMessage(message);
                        return;
                    }
                    pendingSessionCheck.current = null;
                    setAwaitingWriteCheck(false);
                    const latest = sessionTarget(fresh, deletedDay);
                    if (sameSlot(target, latest) && !latest.occupied) {
                        await refreshCommittedWrite(write, generation, false, fresh);
                    } else if (!sameVersion(target, latest)) {
                        applyLoadedContext(fresh, "replace", write);
                        if (markerOf(fresh) === origin.marker) setErrorNotificationMessage(ROW_REVIEW_NOTICE);
                    } else {
                        setErrorNotificationMessage(message);
                    }
                };
                pendingSessionCheck.current = checkDeletion;
                setAwaitingWriteCheck(true);
                await checkDeletion();
                return;
            }
            const { res, body } = result;
            if (!res.ok) {
                if (!isWriteFormCurrent(write) || await handleAuthLost(res.status)) return;
                if (requestConflict(res.status, body, "/insertionMarker")) {
                    await refreshAfterInsertionConflict();
                } else if (requestConflict(res.status, body, "/rowVersion")) {
                    setErrorNotificationMessage(ROW_REVIEW_NOTICE);
                } else {
                    setErrorNotificationMessage(problemMessage(res.status, body, "기록을 삭제하지 못했어요."));
                }
                return;
            }
            await refreshCommittedWrite(write, generation);
        } finally {
            endSessionWrite(write);
        }
    }

    const openDayRef = useRef(openDay);
    useLayoutEffect(() => { openDayRef.current = openDay; });

    async function changeMissingSession(mode: MissingSessionMode, serviceDate: string, intent?: MissingIntent) {
        if (!ctx?.missingSessionEnabled || ctx !== currentContext.current || !matchesContext(markerOf(ctx))
            || isRecordFinalized || ctx.termination || pendingSessionWrite.current || pendingSessionCheck.current || pendingWrite.current
            || (bundled && (selectedRef.current?.status !== "writable" || ctx.selection?.draftKey !== activeKey()))
            || (mode === "overview" ? screen !== "overview" : !canMutate(form) || edit !== activeEdit.current)
            || (mode === "undo" ? !removableBlank : mode === "form" && !canInsertFromForm)
            || (intent && (ctx !== intent.context || edit !== intent.origin))) return;
        const headers = mode === "undo" && form ? writeHeaders(form.target) : sessionInsertionHeaders(markerOf(ctx));
        if (!headers || !beginBusy()) return;
        changingSessions.current = true;
        setDateSheetOpen(false);
        const generation = contextGeneration.current;
        try {
            const response = await requestWithDeadline(WRITE_DEADLINE_MS, async (signal, timeoutReason) => {
                const res = await api("/missing-session", {
                    method: "POST", headers, signal,
                    body: JSON.stringify({
                        action: mode === "undo" ? "undo" : "insert", serviceDate, confirm: Boolean(intent),
                        fingerprint: intent?.plan.fingerprint,
                        holidayConfirmed: intent?.plan.requiresHolidayConfirmation,
                    }),
                }, true, timeoutReason, ctx.selection?.caseId);
                return { res, body: await res.json().catch(() => null) as unknown };
            }).catch(() => null);
            if (!matchesContext(markerOf(ctx), generation) || currentContext.current !== ctx) return;
            setMissingIntent(null);
            if (response && await handleAuthLost(response.res.status)) return;
            if (response?.res.status === 409) {
                if (intent || requestConflict(409, response.body, "/insertionMarker") || requestConflict(409, response.body, "/rowVersion")) {
                    await refreshAfterInsertionConflict();
                } else {
                    setErrorNotificationMessage(mode === "undo"
                        ? "이 회차는 삭제할 수 없어요. 관리자에게 문의해 주세요."
                        : "이 날짜에는 회차를 추가할 수 없어요. 서비스 기간과 담당 일정을 확인해 주세요.");
                }
                return;
            }
            if (!response?.res.ok) {
                // An interrupted confirmation may have committed. Never replay it.
                if (intent && (!response || response.res.status === 408 || response.res.status >= 500)) {
                    if (await loadContext("replace", { afterWrite: true })) {
                        setErrorNotificationMessage("처리 결과를 확인할 수 없어 회차 목록을 다시 불러왔어요. 날짜와 회차를 확인해 주세요.");
                    }
                } else {
                    setErrorNotificationMessage(problemMessage(response?.res.status ?? 0, response?.body, "회차를 변경할 수 없어요. 날짜를 확인해 주세요."));
                }
                return;
            }
            if (!intent) {
                const preview = missingSessionPlan.safeParse(response.body);
                if (!preview.success || preview.data.serviceDate !== serviceDate
                    || (mode === "undo" && preview.data.sessionIndex !== day)) {
                    setErrorNotificationMessage("회차 변경 내용을 확인할 수 없어요. 다시 시도해 주세요.");
                    return;
                }
                if (edit === activeEdit.current) setMissingIntent({ mode, plan: preview.data, context: ctx, origin: edit });
                return;
            }
            const result = missingSessionCommit.safeParse(response.body);
            const fresh = (await loadContext("replace", { afterWrite: true }))?.data;
            if (!fresh || fresh !== currentContext.current) return;
            const index = intent.plan.sessionIndex;
            if (!result.success || result.data.insertionMarker !== markerOf(fresh)
                || result.data.serviceDate !== serviceDate || result.data.sessionIndex !== index
                || !sameCase(sessionTarget(ctx, day), sessionTarget(fresh, index))) return;
            setErrorNotificationMessage(null);
            if (mode === "undo" || (mode === "overview" && intent.plan.moves.length)) return;

            // Only carry in-progress answers into the exact inserted row acknowledged by the server.
            const row = fresh.sessions.find((item) => item.sessionIndex === index);
            if (!row?.insertedBlank || row.locked || !row.id || row.id !== result.data.rowId
                || row.serviceDate.slice(0, 10) !== serviceDate
                || !showDay(fresh, index, "replace", { continuationDate: serviceDate })) {
                setErrorNotificationMessage(INSERTION_REFRESH_NOTICE);
                return;
            }
            const next = activeEdit.current;
            if (mode === "form" && edit && next && !next.review && !next.draftRevision) {
                // Defaults for a regular session are not edits to the empty inserted row.
                const changes = changedDraftFields(edit.draft, edit.baseline);
                replaceEdit({
                    ...next, draft: { ...next.draft, ...changes, _date: serviceDate },
                    draftRevision: ++nextRevision.current,
                });
            }
        } finally {
            changingSessions.current = false;
            finishBusy();
        }
    }

    function handleServiceDateChange(next: string, insert?: boolean) {
        if (insert) {
            void changeMissingSession(screen === "overview" ? "overview" : "form", next);
            return;
        }
        if (!canEditLocalForm(form)) return;
        setServiceDateError(null);
        setField("_date", next);
        setDateSheetOpen(false);
    }

    function updateDraft(key: string, change: (value: unknown) => unknown) {
        const current = activeEdit.current;
        if (!current || !canEditLocalForm(form)) return;
        const value = change(current.draft[key]);
        if (Object.is(current.draft[key], value)) return;
        const next = {
            ...current,
            draft: { ...current.draft, [key]: value },
            draftRevision: ++nextRevision.current,
            review: current.review ? { ...current.review, draft: { ...current.review.draft, [key]: value } } : undefined,
        };
        if (form.editing) {
            next.signedChanges = changedDraftFields(next.draft, current.baseline);
            persistSignedEdit(next);
        }
        if (!form.editing || next.recovering) persistSessionDraft(next, pageIdx);
        replaceEdit(next);
    }

    function setField(k: string, v: unknown) {
        updateDraft(k, () => v);
    }
    function toggleMulti(k: string, o: string) {
        updateDraft(k, (value) => {
            const arr = Array.isArray(value) ? [...value] : [];
            const i = arr.indexOf(o);
            if (i >= 0) arr.splice(i, 1); else arr.push(o);
            return arr;
        });
    }

    function navigateDayPage(nextPage: number) {
        const current = activeEdit.current;
        if (!current || !canEditLocalForm(form)) return;
        replaceEdit({ ...current, form: { ...form } });
        navigateTo("day", { mode: "push", day: form.day, pageIdx: nextPage });
    }

    function openSubmitConfirmation() {
        if (!canMutate(form)) return;
        if (activeEdit.current?.review) {
            setReviewForm(form);
            return;
        }
        const intent = { form };
        submitIntent.current = intent;
        setSubmitConfirmation(intent);
    }

    function reviewLatest(origin: SessionForm | null) {
        const current = activeEdit.current;
        if (!ctx || !current?.review || !canEditLocalForm(origin)) return;
        const { baseline, draft, target } = current.review;
        const fresh = initializeDraft(origin.day, ctx);
        const fence = readFence(origin.target);
        const fencedTarget = fence && sameRow(fence.target, origin.target) ? fence.target : undefined;
        if (!origin.editing || current.signedChanges) {
            const reviewKey = isolatedDraftKey(draftStorageKey(token, target.marker, target.draftScope), target);
            saveSlotDrafts(reviewKey, { drafts: { [target.day]: { pageIdx, draft, target, baseline } } });
        }
        const changedFence = fencedTarget?.versioned && origin.target.rowVersion && !sameVersion(fencedTarget, origin.target);
        const epochChanged = !target.occupied && !sameVersion(target, origin.target);
        const sameSignedTarget = origin.editing && sameSignedDraftRecord(target, origin.target);
        const canKeepChanges = !epochChanged && (!changedFence || sameSignedTarget);
        const changes = !baseline || !canKeepChanges ? {} : Object.fromEntries(
            Object.entries(changedDraftFields(current.draft, fresh)).filter(
                ([key]) => sameValue(baseline[key], fresh[key]),
            ),
        );
        const next = {
            ...current, form: { ...origin }, baseline: fresh, review: undefined,
            draft: { ...fresh, ...changes }, signedChanges: current.signedChanges ? changes : undefined,
            draftRevision: ++nextRevision.current,
        };
        if (changedFence) saveFence(origin.target, null);
        replaceEdit(next);
        if (!origin.editing) persistSessionDraft(next, pageIdx);
        else if (next.signedChanges) persistSignedEdit(next);
        setMomSignature(null);
        setReviewForm(null);
    }

    const lockedForm = form !== null && (isSessionLocked(form, sessionWrite) || (busy && !!missingIntent));
    const mutationBusy = busy || sessionWrite !== null;
    const isRecordFinalized = isRecordFinalizedStatus(ctx?.recordStatus) || Boolean(selected && selected.status !== "writable");
    const canInsert = ctx?.missingSessionEnabled && !isRecordFinalized && !ctx.termination
        && !ctx.sessions.some((row) => row.sessionIndex >= ctx.totalSessions);
    const canInsertFromForm = canInsert && form && !form.session && !editing && !edit?.review && !edit?.recovering
        && day === Math.max(0, ...lockedDays) + 1;
    const removableBlank = ctx?.missingSessionEnabled && form?.session?.insertedBlank && form.session.canRemoveBlank
        && !editing && !clientSignature && !edit?.review && !edit?.recovering && sameValue(draft, edit?.baseline)
        ? form.session.serviceDate.slice(0, 10) : null;
    const showCalendarNotice = ctx !== null
        && (screen === "overview" || screen === "day")
        && calendarError !== null;
    const termination = isVerifiedScreen ? ctx?.termination : undefined;
    const babyLabel = selected ? caregiverBundleBabyLabel(selected) : (screen === "day" ? verifiedServiceRecordBabyLabel(ctx) : null);
    const dayRecordLabel = babyLabel ? `${babyLabel} ${day}회차 기록` : `${day}회차 기록`;
    const deleteQuestion = `${dayRecordLabel}을 삭제할까요?`;

    return (
        <>
        <MobileServiceRecordWizard
            data-component={WIZARD}
            bundle={bundle && selected ? {
                label: caregiverBundleBabyLabel(selected),
                allComplete: bundle.cases.every(isCaseComplete),
                readOnly: selected.status !== "writable",
                panel: bundle.cases.length > 1 ? { id: PANEL_ID, labelId: `${PANEL_ID}-case-${selected.rank}` } : undefined,
                picker: bundle.cases.length > 1 ? (
                    <CaregiverBabyTabs
                        data-component={`${WIZARD}_babies`}
                        cases={bundle.cases}
                        selected={selected.caseId}
                        caregiver={caregiver}
                        panelId={PANEL_ID}
                        disabled={mutationBusy || awaitingWriteCheck}
                        onSelect={changeCase}
                    />
                ) : undefined,
                draftWarning: draftWarning || caseNotice ? (
                    <Alert
                        variant={draftWarning ? "warning" : "info"}
                        data-components={{
                            root: `${WIZARD}_case-notice`,
                            icon: `${WIZARD}_case-notice_icon`,
                            content: `${WIZARD}_case-notice_content`,
                        }}
                    >
                        <AlertDescription>{draftWarning
                            ? "이 기기의 임시저장 공간을 사용할 수 없어요. 화면을 닫거나 새로고침하면 입력 내용이 사라져요."
                            : caseNotice}</AlertDescription>
                    </Alert>
                ) : undefined,
            } : undefined}
            screen={screen}
            phone={phone}
            phoneError={phoneError}
            phoneFieldError={phoneFieldError}
            phoneNotice={phoneNotice}
            invalidReason={invalidReason}
            loadFailedAfterWrite={loadFailedAfterWrite}
            onRetryLoad={() => { if (!busyRef.current) void openLink.current?.(failedLoad.current); }}
            context={ctx}
            header={header}
            day={day}
            pageIdx={pageIdx}
            draft={draft}
            editing={editing}
            clientSignature={clientSignature}
            busy={mutationBusy}
            sessionLocked={lockedForm}
            sessionNeedsReview={Boolean(edit?.review)}
            isRecordFinalized={isRecordFinalized}
            lockedDays={lockedDays}
            nextOpenDay={nextOpenDay}
            openDays={openDays}
            defaultDate={defaultDate}
            onPhoneChange={handlePhoneChange}
            onSubmitPhone={submitPhone}
            onBack={() => {
                if (!busyRef.current && !pendingWrite.current && !pendingSessionCheck.current && (!bundled || !pendingSessionWrite.current)) window.history.back();
            }}
            onHeaderChange={(key, value) => {
                if (ctx === currentContext.current) setHeader((current) => ({ ...current, [key]: value }));
            }}
            onDeliveryTypeChange={(value) => {
                if (ctx === currentContext.current) setHeader((current) => ({ ...current, deliveryType: value }));
            }}
            onSaveHeader={saveHeader}
            onOpenDay={openDay}
            onAddMissingSession={canInsert ? () => { if (!busyRef.current) setDateSheetOpen(true); } : undefined}
            onRemoveBlank={removableBlank ? () => void changeMissingSession("undo", removableBlank) : undefined}
            onOpenDateSheet={() => { if (canEditLocalForm(form) && !form.session?.insertedBlank) setDateSheetOpen(true); }}
            onDeleteSession={() => {
                if (!canMutate(form)) return;
                const intent = { form };
                deleteIntent.current = intent;
                setDeleteConfirmation(intent);
            }}
            serviceDateError={serviceDateError}
            onServiceDateChange={handleServiceDateChange}
            onFieldChange={setField}
            onToggleMulti={toggleMulti}
            onSignatureChange={(signature) => {
                const current = activeEdit.current;
                if (!current || !canEditLocalForm(form)) return;
                replaceEdit({ ...current });
                setMomSignature(signature);
            }}
            onNextPage={() => navigateDayPage(editing ? DAY_PAGES.length - 1 : pageIdx + 1)}
            onOpenSubmitModal={openSubmitConfirmation}
            onEditSection={navigateDayPage}
            slots={{
                submitModal: (
                    <ApprovalTwoButtonModal
                        pendingDisplay="text"
                        open={submitConfirmation !== null}
                        onOpenChange={(open) => {
                            if (!open) {
                                submitIntent.current = null;
                                setSubmitConfirmation(null);
                            }
                        }}
                        data-component="mobile_service-record_submit-modal"
                        title="제출하시겠어요?"
                        description={`확인하면 ${dayRecordLabel}이 ${editing ? "수정 제출" : "제출"}됩니다. 제출하시겠어요?`}
                        isDescriptionVisuallyHidden={false}
                        cancelLabel="취소"
                        approvalLabel="확인"
                        pendingLabel="제출 중…"
                        isPending={lockedForm}
                        onApprove={() => submitDay(submitConfirmation)}
                    />
                ),
                serviceDateSheet: missingIntent && ctx === missingIntent.context && edit === missingIntent.origin ? (
                    <MissingSessionSheet
                        data-component={`${WIZARD}_missing-session`}
                        mode={missingIntent.mode}
                        plan={missingIntent.plan}
                        day={day}
                        busy={busy}
                        holidayLabel={holidayLabel(missingIntent.plan.serviceDate, ctx)}
                        onCancel={() => {
                            setMissingIntent(null);
                            if (missingIntent.mode !== "undo") setDateSheetOpen(true);
                        }}
                        onConfirm={() => void changeMissingSession(missingIntent.mode, missingIntent.plan.serviceDate, missingIntent)}
                    />
                ) : dateSheetOpen && ctx ? (
                    <ServiceDateSheet
                        data-component="mobile_service-record_wizard_service-date-sheet"
                        babyLabel={babyLabel}
                        context={ctx}
                        insertionMode={screen === "overview" ? "overview" : canInsertFromForm ? "form" : undefined}
                        day={screen === "overview" ? 0 : day}
                        value={screen === "overview" ? "" : (draft._date as string) || defaultDate(day)}
                        editing={editing}
                        calendar={serviceCalendar}
                        calendarReady={calendarReady}
                        onClose={() => setDateSheetOpen(false)}
                        onSelect={handleServiceDateChange}
                        onOrderBlocked={(message) => toast({ variant: "destructive", title: message })}
                    />
                ) : null,
                deleteModal: (
                    <ApprovalTwoButtonModal
                        pendingDisplay="text"
                        data-component="mobile_service-record_wizard_delete-modal"
                        open={deleteConfirmation !== null}
                        onOpenChange={(open) => {
                            if (!open && !lockedForm) {
                                deleteIntent.current = null;
                                setDeleteConfirmation(null);
                            }
                        }}
                        title={deleteQuestion}
                        description={`기록과 고객 서명이 모두 삭제됩니다. ${deleteQuestion}`}
                        isDescriptionVisuallyHidden={false}
                        cancelLabel="취소"
                        approvalLabel="삭제"
                        approvalVariant="destructive"
                        isPending={lockedForm}
                        onApprove={() => deleteSession(deleteConfirmation)}
                    />
                ),
                errorNotification: (
                    <NotificationOneButtonModal
                        open={errorNotificationMessage !== null}
                        onOpenChange={(open) => {
                            if (!open && !pendingWrite.current && !pendingSessionCheck.current) setErrorNotificationMessage(null);
                        }}
                        data-component="mobile_service-record_error-notification"
                        title="요청을 완료하지 못했습니다."
                        description={errorNotificationMessage ?? ""}
                        isDescriptionVisuallyHidden={false}
                        buttonLabel={awaitingWriteCheck ? "저장 결과 확인" : "확인"}
                        onAcknowledge={() => {
                            if (awaitingWriteCheck) void retryBundleWriteCheck();
                            else setErrorNotificationMessage(null);
                        }}
                    />
                ),
            }}
        />
        <ApprovalTwoButtonModal
            open={caseSwitch !== null}
            onOpenChange={(open) => { if (!open) setCaseSwitch(null); }}
            data-component={`${WIZARD}_signature-leave`}
            title="작성 화면을 이동할까요?"
            description="입력한 기록은 남지만 아직 제출하지 않은 서명은 지워져요."
            isDescriptionVisuallyHidden={false}
            cancelLabel="계속 작성"
            approvalLabel="이동하기"
            onApprove={() => {
                const move = caseSwitch;
                setCaseSwitch(null);
                if (!busyRef.current && !pendingWrite.current && !pendingSessionCheck.current && !pendingSessionWrite.current) move?.();
            }}
        />
        {completion && (
            <ApprovalTwoButtonModal
                open
                onOpenChange={(open) => { if (!open) setCompletion(null); }}
                data-component={`${WIZARD}_case-completion`}
                title={(
                    <span
                        data-component={`${WIZARD}_case-completion_title_summary`}
                        data-slot="completion-title"
                        className={bundleStyles.completionTitle}
                    >
                        <span data-slot="completion-mark" aria-hidden="true" className={bundleStyles.completionMark}>
                            <Check size={24} strokeWidth={2.6} />
                        </span>
                        {completion.label} {completion.day}회차 제출 완료
                    </span>
                )}
                description={completion.continuation.next
                    ? `${formatMonthDayKo(completion.date)} ${caregiverBundleBabyLabel(completion.continuation.target)} 기록이 남아 있어요.`
                    : `${caregiverBundleBabyLabel(completion.continuation.target)}의 제공기록표에서 작성할 회차를 확인해 주세요.`}
                isDescriptionVisuallyHidden={false}
                cancelLabel="제공기록표로 돌아가기"
                approvalLabel={`${caregiverBundleBabyLabel(completion.continuation.target)} ${completion.continuation.next?.kind === "session"
                    ? `${completion.continuation.next.sessionIndex}회차 작성하기`
                    : completion.continuation.next?.kind === "header" ? "기본정보 작성하기" : "제공기록표 보기"}`}
                onApprove={() => {
                    if (busyRef.current) return;
                    const chosen = selectedRef.current;
                    const list = bundleRef.current;
                    const previous = completion.continuation;
                    if (!chosen || !list) return;
                    const continuation = getCaseContinuation(list.cases, chosen, completion.date);
                    if (!continuation || !sameAssignment(continuation.target, previous.target)) {
                        setCompletion(null);
                        setCaseNotice("작성 가능한 회차가 변경됐어요. 제공기록표를 확인해 주세요.");
                        return;
                    }
                    const { next } = continuation;
                    const options = next?.kind === "session" && previous.next?.kind === "session"
                        && next.sessionIndex === previous.next.sessionIndex
                        ? { continuation: { index: next.sessionIndex, date: completion.date } }
                        : undefined;
                    void selectAndLoad(continuation.target, "push", options);
                }}
            />
        )}
        {reviewForm && (
            <ApprovalTwoButtonModal
                open
                onOpenChange={(open) => { if (!open) setReviewForm(null); }}
                data-component="mobile_service-record_draft-review"
                title="최신 기록을 확인할까요?"
                description="다른 곳에서도 바뀐 항목은 최신 값으로 열려요. 내용을 확인하고 필요한 항목을 다시 입력해 주세요."
                isDescriptionVisuallyHidden={false}
                cancelLabel="내 입력 보기"
                approvalLabel="최신 값 확인"
                onApprove={() => reviewLatest(reviewForm)}
            />
        )}
        {recoveryPrompt && (
            <ApprovalTwoButtonModal
                open
                onOpenChange={(open) => {
                    if (!open && activeRecovery.current === recoveryPrompt) replaceRecoveryPrompt(null);
                }}
                data-component="mobile_service-record_draft-recovery"
                title="이어서 작성할까요?"
                description="저장하지 않은 내용이 이 탭에 남아 있어요. 불러온 내용을 검토한 뒤 다시 제출할 수 있어요."
                isDescriptionVisuallyHidden={false}
                approvalLabel="이어서 작성"
                onApprove={() => restoreDraft(recoveryPrompt)}
            />
        )}
        {termination || showCalendarNotice ? (
            <div data-slot="record-notices" className="sticky inset-x-0 bottom-0 z-40">
                {termination ? (
                    <div className="bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                        <ServiceRecordTerminationBanner
                            data-component="mobile_service-record_termination-notice"
                            termination={termination}
                        />
                    </div>
                ) : null}
                {showCalendarNotice ? (
                    <ServiceRecordCalendarBanner
                        data-component="mobile_service-record_calendar-notice"
                        error={calendarError}
                        loading={!calendarReady && calendarError === null}
                        onRetry={retryCalendar}
                    />
                ) : null}
            </div>
        ) : null}
        </>
    );
}

function makeSessionDraft(session: TokenSession) {
    return {
        _date: session.serviceDate.slice(0, 10),
        ...(session.answers ?? {}),
        etcService: session.etcService ?? "",
        notes: session.notes ?? "",
        paymentConfirmed: Boolean(session.paymentConfirmed),
    };
}

function bindContext(
    data: TokenServiceRecordContext | null,
    bundled: boolean,
    list: ServiceRecordLinkCasesResponse | null,
    choice: ServiceRecordLinkCaseSummary | undefined,
): TokenServiceRecordContext | null {
    if (!bundled) return isTokenContext(data) ? { ...data, selection: undefined } : null;
    if (!list || !choice || !isBundleContext(data)
        || data.sessions.some((session) => session.serviceRecordCaseId && session.serviceRecordCaseId !== choice.caseId)) return null;
    return { ...data, selection: { caseId: choice.caseId, draftKey: caseDraftKey(list.draftScopeId, choice) } };
}

function isBundleContext(data: TokenServiceRecordContext | null): data is TokenServiceRecordContext {
    return data !== null && typeof data === "object" && Number.isSafeInteger(data.totalSessions) && data.totalSessions >= 0
        && (data.header === null || (typeof data.header === "object" && !Array.isArray(data.header)))
        && Array.isArray(data.sessions) && data.sessions.every((session) =>
            session && Number.isSafeInteger(session.sessionIndex) && session.sessionIndex > 0
            && session.sessionIndex <= data.totalSessions && typeof session.locked === "boolean"
            && typeof session.serviceDate === "string");
}

function makeSessionForm(day: number, context: TokenServiceRecordContext, editing: boolean): SessionForm {
    return {
        day, marker: markerOf(context), editing, target: sessionTarget(context, day),
        session: context.sessions.find((row) => row.sessionIndex === day),
    };
}

function isSessionLocked(form: SessionForm, write: SessionWrite | null): boolean {
    if (!write) return false;
    const original = write.edit.form.target;
    if (!original.occupied) return sameSlot(original, form.target);
    if (original.rowId) return sameCase(original, form.target) && original.rowId === form.target.rowId;
    return sameSlot(original, form.target) && form.target.occupied && !form.target.rowId;
}

function canRecoverSlotDraft(draft: StoredSessionDraft | undefined, target: SessionTarget): boolean {
    return Boolean(draft?.recoverable && (!draft.target || sameRow(draft.target, target)));
}

function rebaseSessionEdit(edit: SessionEdit, form: SessionForm, context: TokenServiceRecordContext): SessionEdit {
    if (edit.review) return { ...edit, form };
    const fresh = initializeDraft(form.day, context);
    const changes = changedDraftFields(edit.draft, edit.baseline);
    const epochChanged = !edit.form.target.occupied && !sameVersion(edit.form.target, form.target);
    const draft = initializeDraft(form.day, context, { draft: changes });
    const needsReview = (epochChanged && Object.keys(changes).length > 0) || hasDraftConflict(changes, edit.baseline, fresh);
    return {
        ...edit, form, draft, baseline: fresh,
        review: needsReview ? { target: edit.form.target, draft: edit.draft, baseline: edit.baseline } : undefined,
        signedChanges: form.editing ? changedDraftFields(draft, fresh) : undefined,
    };
}

function initializeDraft(
    day: number,
    context: TokenServiceRecordContext,
    storedDraft?: Pick<StoredSessionDraft, "draft">,
): Record<string, unknown> {
    const { sessions, termination } = context;
    const session = sessions.find((row) => row.sessionIndex === day);
    const serverDraft: Record<string, unknown> = {
        _date: "",
        ...(!session?.locked && !session?.insertedBlank ? DEFAULT_DAILY_ANSWERS : {}),
        etcService: "",
        notes: "",
        paymentConfirmed: false,
        ...(session ? makeSessionDraft(session) : {}),
    };
    if (!storedDraft) return serverDraft;
    const restoredDraft = { ...serverDraft, ...storedDraft.draft };
    if (termination && typeof restoredDraft._date === "string" && restoredDraft._date > termination.day) {
        restoredDraft._date = "";
    }
    return restoredDraft;
}
