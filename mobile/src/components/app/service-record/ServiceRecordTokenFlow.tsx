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
import type {
    ServiceRecordContext,
} from "@babyjamjam/service-record-ui";

import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import { NotificationOneButtonModal } from "@/components/app/ui/NotificationOneButtonModal";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ToastAction } from "@/components/ui/toaster";
import { toast } from "@/hooks/use-toast";
import { MobileServiceRecordWizard } from "@/components/app/service-record/ServiceRecordWizard";
import { GAP_ROOM, ORDER_AFTER, ORDER_BEFORE, ServiceDateSheet } from "@/components/app/service-record/screen/ServiceDateSheet";
import { ServiceRecordCalendarBanner } from "@/components/app/service-record/ServiceRecordCalendarBanner";
import { ServiceRecordTerminationBanner } from "@/components/app/service-record/ServiceRecordTerminationBanner";
import { useTokenBusinessDayCalendar } from "@/hooks/useTokenBusinessDayCalendar";
import { type ServiceDayPolicy } from "@/lib/date/business-days";
import { caregiverBundleBabyLabel, verifiedServiceRecordBabyLabel } from "@/lib/service-records/baby-display";
import {
    bundleCasesSchema, caregiverHeaders, getCaseContinuation, isCaseComplete, isCaseRequest, pickBundleCase,
    sameAssignment, type CaseContinuation,
} from "@/lib/service-records/caregiver-bundle";
import {
    caseDraftKey, createBundleDraftStore, readLastCase, rememberLastCase, type StoredFormState,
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

const WIZARD = "mobile_service-record_wizard";
const PANEL_ID = "service-record-selected-case";
const MOM_APPROVAL_APPROVED = "approved";
const AUTH_LOST_PHONE_NOTICE = "안전을 위해 휴대폰 번호를 다시 확인해 주세요.";
const LINK_RECHECK_DELAY_MS = 60_000;
const CONTEXT_REFRESH_INTERVAL_MS = 5 * 60_000;
const MIDNIGHT_RECHECK_DELAY_MS = 1000;
const KST_OFFSET_MS = 9 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_WINDOW_TIMER_MS = 24 * 60 * 60 * 1000 - 1;
const DRAFT_STORAGE_PREFIX = "daily-service-record-draft";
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
function problemMessage(status: number, data: unknown, fallback: string): string;
function problemMessage(error: unknown, fallback: string): string;
function problemMessage(statusOrError: number | unknown, dataOrFallback: unknown, maybeFallback?: string): string {
    if (typeof statusOrError === "number") {
        const normalized = normalizeApiError(
            { response: { status: statusOrError, data: dataOrFallback } },
            { locale: "ko-KR", operation: "mutation" },
        );
        return normalized.verified ? normalized.message : (maybeFallback as string);
    }
    const normalized = normalizeApiError(statusOrError, { locale: "ko-KR", operation: "mutation" });
    return normalized.verified ? normalized.message : (dataOrFallback as string);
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

const draftStorageKey = (token: string) => `${DRAFT_STORAGE_PREFIX}:${token}`;
const readStoredFormState = (token: string): StoredFormState | null => {
    if (typeof window === "undefined" || !token) return null;
    try {
        const raw = window.sessionStorage.getItem(draftStorageKey(token));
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
const writeStoredFormState = (token: string, value: StoredFormState) => {
    if (typeof window === "undefined" || !token) return;
    try {
        window.sessionStorage.setItem(draftStorageKey(token), JSON.stringify(value));
    } catch {
        // The form remains usable when session storage is unavailable.
    }
};
const clearStoredFormState = (token: string) => {
    if (typeof window === "undefined" || !token) return;
    try {
        window.sessionStorage.removeItem(draftStorageKey(token));
    } catch {
        // Ignore storage cleanup failures after a successful server submission.
    }
};

function clearStoredSessionDraft(token: string, day: number): void {
    const stored = readStoredFormState(token);
    if (!stored?.drafts?.[day]) return;
    const drafts = { ...stored.drafts };
    delete drafts[day];
    if (Object.keys(drafts).length === 0) clearStoredFormState(token);
    else writeStoredFormState(token, { header: stored.header, drafts });
}

function isRecordFinalizedStatus(recordStatus?: string | null): boolean {
    return Boolean(recordStatus && FINALIZED_RECORD_STATUSES.has(recordStatus));
}

/**
 * The token context plus the client's service days. The backend adds `serviceDays` to the context
 * after this UI package's shared type was written; it is optional, so an older context is unchanged.
 */
type TokenServiceRecordContext = ServiceRecordContext & { serviceDays?: ServiceDayPolicy };

type Screen = "loading" | "invalid" | "load-failed" | "phone" | "service" | "overview" | "day" | "done";
type HistoryMode = "none" | "push" | "replace";

type ReadRun = { isCurrent: () => boolean; wait: (ms: number) => Promise<void>; signal: AbortSignal };
type ReadControl = { generation: number; abortOnSupersession: boolean; cancelWait?: () => void; controller?: AbortController };
type GetTimeoutReason = () => DOMException | undefined;
type BundleWrite = {
    mode: HistoryMode;
    acknowledged: boolean;
    result: (data: TokenServiceRecordContext) => "confirmed" | "unchanged" | "conflict";
    session?: number;
    submittedDate?: string;
    editing?: boolean;
};
type FailedLoad = { historyMode: HistoryMode; afterWrite: boolean };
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
        const timer = setTimeout(() => {
            if (run.isCurrent()) {
                timeoutReason = new DOMException("The operation timed out.", "TimeoutError");
                controller.abort(timeoutReason);
            }
        }, READ_ATTEMPT_TIMEOUT_MS);
        try {
            const response = await request(path, { signal: controller.signal }, () => timeoutReason);
            if (!run.isCurrent()) break;
            if (!isTransientReadStatus(response.status)) {
                if (!response.ok) {
                    const data: T | null = path === "/link" ? await response.json().catch(() => null) : null;
                    return { kind: "definitive", status: response.status, data };
                }
                try {
                    const data: T = await response.json();
                    return run.isCurrent() ? { kind: "ok", data } : { kind: "stopped" };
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
            }
        } catch {
            // The request wrapper already reports rejected fetches.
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
    const state = selectionKey ? { serviceRecordCase: selectionKey } : null;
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
    return { screen: "day", day, pageIdx };
}

export function ServiceRecordTokenFlow({ rawToken, token }: { rawToken: string; token: string }) {
    const bundled = isServiceRecordBundleToken(token);
    const [bundle, setBundle] = useState<ServiceRecordLinkCasesResponse | null>(null);
    const bundleRef = useRef<ServiceRecordLinkCasesResponse | null>(null);
    const selectedRef = useRef<ServiceRecordLinkCaseSummary | undefined>(undefined);
    const [selected, setSelected] = useState<ServiceRecordLinkCaseSummary>();
    const [caregiver, setCaregiver] = useState<string>();
    const [bundleDrafts] = useState(createBundleDraftStore);
    const [draftWarning, setDraftWarning] = useState(false);
    const [caseSwitch, setCaseSwitch] = useState<(() => void) | null>(null);
    const [completion, setCompletion] = useState<{
        label: string; day: number; date: string; continuation: CaseContinuation;
    } | null>(null);
    const [caseNotice, setCaseNotice] = useState<string | null>(null);
    const busyRef = useRef(false);
    const pendingWrite = useRef<BundleWrite | null>(null);
    const [awaitingWriteCheck, setAwaitingWriteCheck] = useState(false);
    const backgroundRead = useRef<AbortController | null>(null);
    const mounted = useRef(false);
    const readControl = useRef<ReadControl>({ generation: 0, abortOnSupersession: bundled });
    const contextIsStale = useRef(false);
    const recoverCase = useRef<((mode: HistoryMode, run: ReadRun) => Promise<void>) | null>(null);
    const refreshBundle = useRef<((signal: AbortSignal) => Promise<void>) | null>(null);
    const openLink = useRef<((mode: HistoryMode, afterWrite?: boolean) => Promise<void>) | null>(null);
    const failedLoadMode = useRef<HistoryMode>("replace");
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
    const [header, setHeader] = useState<Record<string, string>>({ deliveryType: "자연분만" });
    const [day, setDay] = useState(1);
    const [pageIdx, setPageIdx] = useState(0);
    const [draft, setDraft] = useState<Record<string, unknown>>({});
    const [editing, setEditing] = useState(false);
    const [clientSignature, setMomSignature] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [submitModalOpen, setSubmitModalOpen] = useState(false);
    const [errorNotificationMessage, setErrorNotificationMessage] = useState<string | null>(null);
    const [dateSheetOpen, setDateSheetOpen] = useState(false);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [serviceDateError, setServiceDateError] = useState<string | null>(null);
    const activeKey = useCallback(() => {
        const scope = bundleRef.current?.draftScopeId;
        const chosen = selectedRef.current;
        return scope && chosen ? caseDraftKey(scope, chosen) : undefined;
    }, []);

    const getDrafts = useCallback(() => {
        const key = activeKey();
        return bundled ? (key ? bundleDrafts.read(key) : null) : readStoredFormState(token);
    }, [activeKey, bundleDrafts, bundled, token]);

    const saveDrafts = useCallback((value: StoredFormState | null) => {
        const key = activeKey();
        if (bundled) {
            if (!key) return;
            bundleDrafts.write(key, value);
            setDraftWarning(bundleDrafts.hasUnsaved());
        } else if (value) {
            writeStoredFormState(token, value);
        } else {
            clearStoredFormState(token);
        }
    }, [activeKey, bundleDrafts, bundled, token]);

    const discardSessionDraft = useCallback((index: number) => {
        if (!bundled) {
            clearStoredSessionDraft(token, index);
            return;
        }
        const stored = getDrafts();
        if (!stored?.drafts?.[index]) return;
        const drafts = { ...stored.drafts };
        delete drafts[index];
        saveDrafts(Object.keys(drafts).length ? { ...stored, drafts } : null);
    }, [bundled, getDrafts, saveDrafts, token]);

    const clearBundle = useCallback(() => {
        const scope = bundleRef.current?.draftScopeId;
        if (scope) {
            bundleDrafts.prune(scope, new Set());
            rememberLastCase(scope, undefined);
        }
        pendingWrite.current = null;
        setAwaitingWriteCheck(false);
        bundleRef.current = null;
        selectedRef.current = undefined;
        setBundle(null);
        setSelected(undefined);
        setCaregiver(undefined);
        setMomSignature(null);
        setDraft({});
        setHeader({ deliveryType: "자연분만" });
        setCaseSwitch(null);
        setCompletion(null);
        setDraftWarning(false);
        setCaseNotice(null);
    }, [bundleDrafts]);

    const publishBundle = useCallback((list: ServiceRecordLinkCasesResponse) => {
        const previous = bundleRef.current;
        const { draftScopeId: scope, cases } = list;
        if (previous && previous.draftScopeId !== scope) clearBundle();
        bundleDrafts.prune(scope, new Set(cases.filter((item) => item.status === "writable")
            .map((item) => caseDraftKey(scope, item))));
        setDraftWarning(bundleDrafts.hasUnsaved());
        bundleRef.current = list;
        setBundle(list);
    }, [bundleDrafts, clearBundle]);

    const navigateTo = useCallback((
        nextScreen: Screen,
        options: { mode?: HistoryMode; day?: number; pageIdx?: number; failedLoad?: FailedLoad } = {},
    ) => {
        if (!mounted.current || (closed.current && nextScreen !== "invalid")) return;
        setScreen(nextScreen);
        if (options.failedLoad) {
            failedLoadMode.current = options.failedLoad.historyMode;
        }
        setLoadFailedAfterWrite(options.failedLoad?.afterWrite ?? false);
        // The submit dialog describes the day that was open when it was raised; any navigation retires it.
        setSubmitModalOpen(false);
        setDateSheetOpen(false);
        setDeleteModalOpen(false);
        setServiceDateError(null);
        if (options.day !== undefined) setDay(options.day);
        if (options.pageIdx !== undefined) setPageIdx(options.pageIdx);
        if (options.mode && options.mode !== "none") {
            writeWizardHistory(nextScreen, options.mode, options.day, options.pageIdx, activeKey());
        }
    }, [activeKey]);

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

    async function writeCase(path: string, init: RequestInit) {
        if (!bundled) return api(path, init);
        const caseId = selectedRef.current?.caseId;
        const controller = new AbortController();
        let timeoutReason: DOMException | undefined;
        const timer = setTimeout(() => {
            timeoutReason = new DOMException("The operation timed out.", "TimeoutError");
            controller.abort(timeoutReason);
        }, READ_ATTEMPT_TIMEOUT_MS);
        try {
            return await api(path, { ...init, signal: controller.signal }, true, () => timeoutReason, caseId);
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
        setCtx(null);
        setPhoneNotice(null);
        setErrorNotificationMessage(null);
        setBusy(false);
        setInvalidReason("unavailable");
        navigateTo("invalid", { mode: "replace" });
    }, [bundled, clearBundle, navigateTo]);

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
            setCtx(null);
            navigateTo("loading");
        }
        const unavailable = await recheckLinkUnavailable();
        if (!mounted.current || closed.current || isCurrent?.() === false) return;
        if (unavailable) {
            showUnavailable();
            return;
        }
        setCtx(null);
        if (notice) {
            setPhoneError(null);
            setPhoneFieldError(null);
            setPhoneNotice(notice);
        }
        navigateTo("phone", { mode });
    }, [bundled, clearBundle, navigateTo, recheckLinkUnavailable, showUnavailable]);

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
                } else {
                    const termination = data?.termination;
                    if (termination) {
                        active = false;
                        setCtx((prev) => prev && !prev.termination ? { ...prev, termination } : prev);
                    }
                }
            } catch {
                // Keep the current screen and let the next trigger retry.
            }
        }

        function refreshOnReturn() {
            // A reload after a write owns the stale context until its fresh copy commits.
            if (!active || closed.current || busyRef.current || pendingWrite.current || contextIsStale.current || refreshingContext.current) return;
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
    }, [api, bundled, closesAt, redirectAfterAuthLoss, shouldRefreshContext]);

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

    const showDay = useCallback((
        data: TokenServiceRecordContext,
        index: number,
        mode: HistoryMode,
        requestedPage?: number,
    ): boolean => {
        if (!data.header || isRecordFinalizedStatus(data.recordStatus)
            || (bundled && selectedRef.current?.status !== "writable")) return false;
        const session = data.sessions.find((row) => row.sessionIndex === index);
        const locked = session?.locked === true;
        if (!locked) {
            const submitted = new Set(data.sessions.filter((row) => row.locked).map((row) => row.sessionIndex));
            if (!openSessionIndexes(submitted, data.totalSessions).includes(index)) return false;
        }
        const stored = getDrafts()?.drafts?.[index];
        const editVersion = session?.updatedAt ?? session?.submittedAt ?? undefined;
        const canRestoreEdit = bundled && locked && editVersion !== undefined && stored?.editVersion === editVersion;
        const restored = locked ? (canRestoreEdit ? stored : undefined) : (stored?.editVersion ? undefined : stored);
        setEditing(locked);
        setMomSignature(null);
        setDraft(locked && session
            ? { ...makeSessionDraft(session), ...restored?.draft }
            : initializeUnlockedDraft(index, data, restored?.draft));
        const page = requestedPage ?? restored?.pageIdx ?? (locked ? DAY_PAGES.length - 1 : 0);
        navigateTo("day", { mode, day: index, pageIdx: Math.min(Math.max(page, 0), DAY_PAGES.length - 1) });
        return true;
    }, [bundled, getDrafts, navigateTo]);

    const applyContext = useCallback((
        data: TokenServiceRecordContext,
        historyMode: HistoryMode,
        historyTarget?: WizardHistoryTarget,
        continuation?: { index: number; date: string },
    ) => {
        const chosen = selectedRef.current;
        const stored = getDrafts();
        const serverHeader = (data.header as Record<string, string>) ?? {};
        setCtx(data);
        if (bundled) setCaregiver(data.employee?.name);
        setDraft({});
        setEditing(false);
        setMomSignature(null);
        setHeader(data.header
            ? { deliveryType: "자연분만", ...serverHeader }
            : { deliveryType: "자연분만", ...(stored?.header ?? {}) });

        const submittedCount = data.sessions.filter((session) => session.locked).length;
        if (chosen && bundleRef.current) {
            // The selected case's fresh server state can advance before the next list request.
            const progress = { submittedSessions: submittedCount, totalSessions: data.totalSessions };
            const updated = { ...chosen, progress };
            const list = { ...bundleRef.current, cases: bundleRef.current.cases.map((item) =>
                sameAssignment(item, updated) ? updated : item) };
            bundleRef.current = list;
            setBundle(list);
            selectedRef.current = updated;
            setSelected(updated);
        }
        if (data.totalSessions > 0 && submittedCount === data.totalSessions) {
            saveDrafts(null);
            navigateTo("done", { mode: historyMode });
            return;
        }
        if (historyTarget?.screen === "day" && historyTarget.day !== undefined
            && showDay(data, historyTarget.day, historyMode, historyTarget.pageIdx)) return;
        const index = continuation?.index;
        if (index !== undefined && continuation) {
            const session = data.sessions.find((row) => row.sessionIndex === index);
            const planned = data.plannedSessionDates?.find((row) => row.sessionIndex === index);
            const savedDate = stored?.drafts?.[index]?.draft?._date;
            const serverDate = (session?.serviceDate || planned?.serviceDate)?.slice(0, 10);
            if (!session?.locked && (!serverDate || serverDate === continuation.date)
                && (!savedDate || savedDate === continuation.date)
                && (!data.termination || continuation.date <= data.termination.day)
                && showDay(data, index, historyMode)) {
                setDraft((current) => ({ ...current, _date: continuation.date }));
                return;
            }
        }
        navigateTo(data.header || (chosen && chosen.status !== "writable") ? "overview" : "service", { mode: historyMode });
    }, [bundled, getDrafts, navigateTo, saveDrafts, showDay]);

    const loadContext = useCallback(async (
        historyMode: HistoryMode = "replace",
        { afterWrite = false, run, allowRecovery = true, historyTarget, continuation }: {
            afterWrite?: boolean;
            run?: ReadRun;
            allowRecovery?: boolean;
            historyTarget?: WizardHistoryTarget;
            continuation?: { index: number; date: string };
        } = {},
    ): Promise<TokenServiceRecordContext | null> => {
        if (closed.current) return null;
        contextGeneration.current += 1;
        if (afterWrite) contextIsStale.current = true;
        const readRun = run ?? startRead();
        const chosen = selectedRef.current;
        const result = await readSelectedContext(chosen?.caseId, readRun);
        if (!readRun.isCurrent() || result.kind === "stopped") return null;
        if (result.kind === "exhausted" || (result.kind === "ok" && bundled && !isBundleContext(result.data))) {
            navigateTo("load-failed", { mode: "none", failedLoad: { historyMode, afterWrite } });
            return null;
        }
        if (result.kind === "definitive") {
            const authLost = result.status === 401 || result.status === 403;
            if (bundled) {
                setBundle(null);
                setCaseSwitch(null);
                setCtx(null);
                setMomSignature(null);
                setHeader({ deliveryType: "자연분만" });
                setDraft({});
                setCompletion(null);
                navigateTo("loading", { mode: "none" });
                if (allowRecovery && (authLost || result.status === 404)) {
                    await recoverCase.current?.(historyMode, readRun);
                } else {
                    navigateTo("load-failed", { mode: "none", failedLoad: { historyMode, afterWrite } });
                }
                return null;
            }
            if (afterWrite && authLost) {
                await redirectAfterAuthLoss(historyMode, null, readRun.isCurrent);
                return null;
            }
            setCtx(null);
            navigateTo(authLost ? "phone" : "invalid", { mode: historyMode });
            return null;
        }
        applyContext(result.data, historyMode, historyTarget, continuation);
        return result.data;
    }, [applyContext, bundled, navigateTo, readSelectedContext, redirectAfterAuthLoss, startRead]);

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
        setAwaitingWriteCheck(false);
        rememberLastCase(list.draftScopeId, allowed);
        setCtx(null);
        setDraft({});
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
    }, [loadContext, navigateTo, startRead]);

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
                    setCtx(null);
                    setMomSignature(null);
                    setDraft({});
                    setHeader({ deliveryType: "자연분만" });
                    setCompletion(null);
                    navigateTo("loading");
                    await loadBundle("replace", startRead(), { recovery: true });
                    return;
                }
                if (!isBundleContext(fresh.data)) return;
                const data = fresh.data;
                const oldSession = ctx?.sessions.find((session) => session.sessionIndex === day);
                const newSession = data.sessions.find((session) => session.sessionIndex === day);
                const openedElsewhere = (screen === "service" && data.header)
                    || (screen === "day" && (newSession?.locked !== oldSession?.locked
                        || newSession?.updatedAt !== oldSession?.updatedAt
                        || day > data.totalSessions || isRecordFinalizedStatus(data.recordStatus)));
                if (openedElsewhere) {
                    if (newSession?.locked) discardSessionDraft(day);
                    applyContext(data, "replace");
                    setCaseNotice("다른 화면에서 저장된 변경사항을 불러왔어요.");
                    return;
                }
                setCtx(data);
            } catch {
                // The write endpoints still verify access. Refresh on the next visibility or timer event.
            }
        };
    }, [api, applyContext, ctx, day, discardSessionDraft, loadBundle, navigateTo, publishBundle,
        redirectAfterAuthLoss, screen, selectAndLoad, showUnavailable, startRead]);

    // Validate the public link first, then restore a previously verified browser session.
    useEffect(() => {
        let alive = true;
        const control = readControl.current;
        async function open(historyMode: HistoryMode, afterWrite = false) {
            if (!alive || !mounted.current) return;
            const run = beginRead(control, () => alive && mounted.current && !closed.current);
            navigateTo("loading", { mode: "none" });
            type LinkBody = { valid?: unknown; reason?: unknown } | null;
            const result = await readWithRetry<LinkBody>(
                "/link", (path, init, getTimeoutReason) => api(path, init, false, getTimeoutReason), run,
            );
            if (!run.isCurrent() || result.kind === "stopped") return;
            if (result.kind === "exhausted") {
                navigateTo("load-failed", { mode: "none", failedLoad: { historyMode, afterWrite } });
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
                if (bundled) await loadBundle(historyMode, run, { afterWrite });
                else await loadContext(historyMode, { afterWrite, run });
            } catch {
                if (run.isCurrent()) navigateTo("invalid", { mode: historyMode });
            }
        }
        // Manual retry uses the same open sequence for this effect's token and lifetime.
        openLink.current = open;
        void open("replace");
        return () => {
            alive = false;
            openLink.current = null;
            control.generation++;
            if (control.abortOnSupersession) control.controller?.abort();
            control.cancelWait?.();
        };
    }, [api, bundled, clearBundle, loadBundle, loadContext, navigateTo, token]);

    // Keep history blocked until the fresh or cleared context commits.
    useEffect(() => {
        contextIsStale.current = false;
    }, [ctx]);

    const confirmLeavingSignature = useCallback((move: () => void) => {
        if (clientSignature) setCaseSwitch(() => move);
        else move();
    }, [clientSignature]);

    useEffect(() => {
        const handlePopState = () => {
            const pathToken = /^\/service-record\/([^/]+)\/?$/.exec(window.location.pathname)?.[1];
            if (closed.current || !pathToken || normalizeServiceRecordLinkToken(pathToken) !== token) return;
            if (contextIsStale.current || busyRef.current || pendingWrite.current) {
                if (bundled) writeWizardHistory(screen, "replace", day, pageIdx, activeKey());
                return;
            }
            if (!ctx) return;
            const target = readWizardHistory();

            if (bundled) {
                const list = bundleRef.current;
                if (!target || !list) return;
                const targetKey = window.history.state?.serviceRecordCase;
                const allowed = list.cases.find((item) => caseDraftKey(list.draftScopeId, item) === targetKey);
                const current = selectedRef.current;
                const restoreCurrent = () => writeWizardHistory(screen, "replace", day, pageIdx, activeKey());
                if (!allowed || !current) {
                    restoreCurrent();
                    return;
                }
                if (!sameAssignment(current, allowed)) {
                    if (clientSignature) restoreCurrent();
                    confirmLeavingSignature(() => { void selectAndLoad(allowed, "replace", { historyTarget: target }); });
                    return;
                }
                // Older wizard entries cannot reopen a completed or read-only case for writing.
                if (isCaseComplete(current)) {
                    navigateTo("done", { mode: "replace" });
                    return;
                }
                if (target.screen === "day" && target.day === day && screen === "day"
                    && target.pageIdx !== undefined && current.status === "writable") {
                    navigateTo("day", { day, pageIdx: Math.min(Math.max(target.pageIdx, 0), DAY_PAGES.length - 1) });
                    return;
                }
                if (clientSignature) restoreCurrent();
                confirmLeavingSignature(() => {
                    setMomSignature(null);
                    if (target.screen === "day" && target.day !== undefined
                        && showDay(ctx, target.day, "replace", target.pageIdx)) return;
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
            if (!ctx.header || target.day === undefined || target.pageIdx === undefined) {
                navigateTo(ctx.header ? "overview" : "service", { mode: "replace" });
                return;
            }
            const targetDay = Math.min(Math.max(target.day, 1), Math.max(ctx.totalSessions, 1));
            if (!showDay(ctx, targetDay, "none", target.pageIdx)) navigateTo("overview", { mode: "replace" });
        };

        window.addEventListener("popstate", handlePopState);
        return () => window.removeEventListener("popstate", handlePopState);
    }, [activeKey, bundled, clientSignature, confirmLeavingSignature, ctx, day, navigateTo, pageIdx, screen, selectAndLoad, showDay, token]);

    useEffect(() => {
        if (!bundled || (!draftWarning && !clientSignature && !busy && !awaitingWriteCheck)) return;
        const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = "";
        };
        window.addEventListener("beforeunload", warnBeforeLeaving);
        return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
    }, [awaitingWriteCheck, bundled, busy, clientSignature, draftWarning]);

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
        setDateSheetOpen(false);
        setSubmitModalOpen(false);
        setDeleteModalOpen(false);
        setErrorNotificationMessage(null);
        if (bundled) {
            pendingWrite.current = null;
            setAwaitingWriteCheck(false);
            setBundle(null);
            setCtx(null);
            setDraft({});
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
        if (pendingWrite.current || busyRef.current || caseId === selectedRef.current?.caseId) return;
        const target = bundleRef.current?.cases.find((item) => item.caseId === caseId);
        if (!target) return;
        confirmLeavingSignature(() => { void selectAndLoad(target, "push"); });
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
    useLayoutEffect(() => {
        if (bundled && (!ctx || selectedRef.current?.status !== "writable")) return;
        if (screen === "service") {
            saveDrafts({ ...(getDrafts() ?? {}), header });
            return;
        }
        if (screen === "day" && (!editing || bundled)) {
            const session = ctx?.sessions.find((row) => row.sessionIndex === day);
            const editVersion = editing ? session?.updatedAt ?? session?.submittedAt ?? undefined : undefined;
            if (editing && !editVersion) return;
            const stored = getDrafts();
            saveDrafts({ header, drafts: { ...stored?.drafts, [day]: { pageIdx, draft, editVersion } } });
        }
    }, [bundled, ctx, day, draft, editing, getDrafts, header, pageIdx, saveDrafts, screen]);

    async function reconcileBundleWrite(write: BundleWrite): Promise<void> {
        const chosen = selectedRef.current;
        if (!chosen) return;
        const run = startRead();
        pendingWrite.current = write;
        setAwaitingWriteCheck(true);
        setSubmitModalOpen(false);
        setDeleteModalOpen(false);
        const result = await readSelectedContext(chosen.caseId, run);
        if (!run.isCurrent()) return;
        if (result.kind === "definitive"
            && await handleAuthLost(result.status)) return;
        if (result.kind !== "ok" || !isBundleContext(result.data)) {
            setErrorNotificationMessage("연결을 확인한 뒤 저장 결과를 다시 확인해 주세요. 입력한 내용은 남아 있어요.");
            return;
        }

        const { data } = result;
        const outcome = write.result(data);
        if (outcome === "unchanged" && write.acknowledged) {
            setErrorNotificationMessage("서버에서 아직 저장 결과를 확인하지 못했어요. 잠시 후 다시 확인해 주세요.");
            return;
        }
        pendingWrite.current = null;
        setAwaitingWriteCheck(false);
        if (outcome === "unchanged") {
            setErrorNotificationMessage("저장된 기록을 찾지 못했어요. 입력 내용을 확인한 뒤 다시 시도해 주세요.");
            return;
        }
        if (outcome === "conflict") {
            applyContext(data, "replace");
            setErrorNotificationMessage("이미 저장된 기록이 있어요. 제공기록표에서 확인해 주세요.");
            return;
        }

        if (write.session !== undefined) discardSessionDraft(write.session);
        else {
            const stored = getDrafts();
            saveDrafts(stored?.drafts ? { drafts: stored.drafts } : null);
        }
        applyContext(data, write.mode);

        if (!write.submittedDate || write.session === undefined) return;
        if (write.editing) {
            toast({ variant: "success", title: `${write.session}회차 수정이 저장됐어요` });
            return;
        }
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
        const continuation = getCaseContinuation(summaries.data.cases, confirmed, write.submittedDate);
        if (continuation) {
            setCompletion({
                label: caregiverBundleBabyLabel(confirmed),
                day: write.session,
                date: write.submittedDate,
                continuation,
            });
        } else {
            setCaseNotice(`${caregiverBundleBabyLabel(confirmed)} ${write.session}회차 제출을 확인했어요.`);
        }
    }

    async function retryBundleWriteCheck() {
        const write = pendingWrite.current;
        if (!write || !beginBusy()) return;
        setErrorNotificationMessage(null);
        try {
            await reconcileBundleWrite(write);
        } finally {
            finishBusy();
        }
    }

    async function saveHeader() {
        if (bundled && pendingWrite.current) return retryBundleWriteCheck();
        if ((bundled && selectedRef.current?.status !== "writable") || !beginBusy()) return;
        try {
            const check: BundleWrite["result"] = (data) => {
                if (!data.header) return "unchanged";
                return SERVICE_RECORD_HEADER_KEYS.every((key) => String(data.header?.[key] ?? "") === (header[key] ?? ""))
                    ? "confirmed" : "conflict";
            };
            const request = { method: "PUT", body: JSON.stringify(header) };
            let response: Response;
            try {
                response = await writeCase("/header", request);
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
            clearStoredFormState(token);
            await loadContext("replace", { afterWrite: true });
        } finally { finishBusy(); }
    }

    function openDay(index: number, editExisting = false) {
        if (!ctx || busyRef.current || index < 1 || index > ctx.totalSessions) return;
        if (editExisting && !ctx.sessions.some((row) => row.sessionIndex === index && row.locked)) return;
        showDay(ctx, index, "push");
    }

    async function submitDay() {
        if (bundled && pendingWrite.current) return retryBundleWriteCheck();
        if ((bundled && selectedRef.current?.status !== "writable") || !beginBusy()) return;
        // Captured before any await: the toast fires after the context reloads.
        const submittedDay = day;
        const wasEditing = editing;
        const serviceDate = (draft["_date"] as string) ?? defaultDate(day);
        try {
            const currentSession = ctx?.sessions.find((session) => session.sessionIndex === day);
            const body = {
                serviceDate,
                answers: Object.fromEntries(Object.entries(draft).filter(([k]) => !k.startsWith("_"))),
                etcService: (draft["etcService"] as string) ?? undefined,
                notes: (draft["notes"] as string) ?? undefined,
                paymentConfirmed: Boolean(draft["paymentConfirmed"]),
                momApproval: MOM_APPROVAL_APPROVED,
                ...(!currentSession?.clientSignature && clientSignature ? { clientSignature } : {}),
            };
            const writeCheck = (acknowledged: boolean): BundleWrite => ({
                mode: "push",
                acknowledged,
                session: submittedDay,
                submittedDate: serviceDate,
                editing: wasEditing,
                result: (data) => {
                    const row = data.sessions.find((item) => item.sessionIndex === submittedDay);
                    if (!row?.locked) return wasEditing ? "conflict" : "unchanged";
                    if (row.serviceDate.slice(0, 10) !== serviceDate) {
                        return wasEditing && row.updatedAt === currentSession?.updatedAt ? "unchanged" : "conflict";
                    }
                    if (acknowledged) return "confirmed";
                    if (!wasEditing) return body.clientSignature && row.clientSignature !== body.clientSignature
                        ? "conflict" : "confirmed";
                    const sameFields = (row.notes ?? "") === (body.notes ?? "").trim()
                        && (row.etcService ?? "") === (body.etcService ?? "").trim()
                        && Boolean(row.paymentConfirmed) === body.paymentConfirmed
                        && Object.entries(body.answers).filter(([key]) =>
                            !["notes", "etcService", "paymentConfirmed"].includes(key))
                            .every(([key, value]) => JSON.stringify(row.answers?.[key]) === JSON.stringify(value));
                    if (sameFields) return "confirmed";
                    return row.updatedAt === currentSession?.updatedAt ? "unchanged" : "conflict";
                },
            });
            const request = { method: "POST", body: JSON.stringify(body) };
            let res: Response;
            try {
                res = await writeCase(`/sessions/${day}/submit`, request);
            } catch {
                if (bundled && mounted.current && !closed.current) await reconcileBundleWrite(writeCheck(false));
                else if (mounted.current && !closed.current) setErrorNotificationMessage("제출됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 제출해 주세요.");
                return;
            }
            if (!mounted.current || closed.current) return;
            if (bundled && (res.ok || isTransientReadStatus(res.status) || res.status === 409)) {
                await reconcileBundleWrite(writeCheck(res.ok));
                return;
            }
            if (!res.ok) {
                if (await handleAuthLost(res.status)) return;
                const e: unknown = await res.json().catch(() => ({}));
                if (!mounted.current || closed.current) return;
                const normalized = normalizeApiError(
                    { response: { status: res.status, data: e } },
                    { locale: "ko-KR", operation: "mutation" },
                );
                if (problemCode(normalized, e) === "CLIENT_SIGNATURE_REQUIRED") {
                    setErrorNotificationMessage("산모 서명이 필요합니다.");
                } else if (
                    res.status === 400 && problemCode(normalized, e) === "VALIDATION_FAILED"
                    && e && typeof e === "object" && "errors" in e && Array.isArray(e.errors)
                    && e.errors.some((error: unknown) => error && typeof error === "object"
                        && "pointer" in error && error.pointer === "/serviceDate")
                ) {
                    if (!editing) navigateTo("day", { mode: "replace", day, pageIdx: 0 });
                    setServiceDateError(serviceDateErrorMessage("serviceDateReason" in e ? e.serviceDateReason : undefined));
                    setSubmitModalOpen(false);
                } else if (problemCode(normalized, e) === "REQUEST_CONFLICT") {
                    setErrorNotificationMessage("이미 처리되었거나 수정할 수 없는 상태예요.");
                } else {
                    setErrorNotificationMessage(normalized.verified ? normalized.message : "제출에 실패했어요.");
                }
                return;
            }
            if (!editing) clearStoredSessionDraft(token, submittedDay);
            setSubmitModalOpen(false);
            setEditing(false);
            setMomSignature(null);
            const loaded = await loadContext("push", { afterWrite: true });
            if (loaded && wasEditing && mounted.current && !closed.current) {
                toast({
                    variant: "success",
                    title: `${submittedDay}회차 수정이 저장됐어요`,
                    action: (
                        <ToastAction onClick={() => openDayRef.current(submittedDay, true)}>
                            기록 보기
                        </ToastAction>
                    ),
                });
            }
        } finally { finishBusy(); }
    }

    async function deleteSession() {
        if (bundled && pendingWrite.current) return retryBundleWriteCheck();
        const deletedDay = day;
        if (!ctx?.sessions.some((row) => row.sessionIndex === deletedDay)
            || (bundled && selectedRef.current?.status !== "writable") || !beginBusy()) return;
        try {
            const writeCheck = (acknowledged: boolean): BundleWrite => ({
                mode: "push", acknowledged, session: deletedDay,
                result: (data) => data.sessions.some((row) => row.sessionIndex === deletedDay) ? "unchanged" : "confirmed",
            });
            let res: Response;
            try {
                res = await writeCase(`/sessions/${deletedDay}`, { method: "DELETE" });
            } catch {
                if (bundled && mounted.current && !closed.current) await reconcileBundleWrite(writeCheck(false));
                else if (mounted.current && !closed.current) setErrorNotificationMessage("삭제됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.");
                return;
            }
            if (!mounted.current || closed.current) return;
            if (await handleAuthLost(res.status)) return;
            if (bundled && (res.ok || isTransientReadStatus(res.status) || res.status === 409)) {
                await reconcileBundleWrite(writeCheck(res.ok));
                return;
            }
            if (!res.ok) {
                const body: unknown = await res.json().catch(() => ({}));
                if (!mounted.current || closed.current) return;
                setErrorNotificationMessage(problemMessage(res.status, body, "기록을 삭제하지 못했어요."));
                return;
            }
            clearStoredSessionDraft(token, deletedDay);
            setDeleteModalOpen(false);
            const loaded = await loadContext("push", { afterWrite: true });
            if (loaded && mounted.current && !closed.current) toast({ variant: "success", title: `${deletedDay}회차 기록을 삭제했어요` });
        } catch {
            if (mounted.current && !closed.current) setErrorNotificationMessage("기록을 삭제하지 못했어요.");
        } finally {
            finishBusy();
        }
    }

    const openDayRef = useRef(openDay);
    useEffect(() => { openDayRef.current = openDay; });

    function handleServiceDateChange(next: string) {
        setServiceDateError(null);
        setField("_date", next);
        setDateSheetOpen(false);
    }

    const setField = (k: string, v: unknown) => setDraft((d) => ({ ...d, [k]: v }));
    const toggleMulti = (k: string, o: string) =>
        setDraft((d) => {
            const arr = Array.isArray(d[k]) ? [...(d[k] as string[])] : [];
            const i = arr.indexOf(o);
            if (i >= 0) arr.splice(i, 1); else arr.push(o);
            return { ...d, [k]: arr };
        });

    const isRecordFinalized = isRecordFinalizedStatus(ctx?.recordStatus) || Boolean(selected && selected.status !== "writable");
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
                        disabled={busy || awaitingWriteCheck}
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
            onRetryLoad={() => {
                if (busyRef.current) return;
                void openLink.current?.(failedLoadMode.current, loadFailedAfterWrite);
            }}
            context={ctx}
            header={header}
            day={day}
            pageIdx={pageIdx}
            draft={draft}
            editing={editing}
            clientSignature={clientSignature}
            busy={busy}
            isRecordFinalized={isRecordFinalized}
            lockedDays={lockedDays}
            nextOpenDay={nextOpenDay}
            openDays={openDays}
            defaultDate={defaultDate}
            onPhoneChange={handlePhoneChange}
            onSubmitPhone={submitPhone}
            onBack={() => {
                if (!busyRef.current && !pendingWrite.current) window.history.back();
            }}
            onHeaderChange={(key, value) => setHeader((current) => ({ ...current, [key]: value }))}
            onDeliveryTypeChange={(value) => setHeader((current) => ({ ...current, deliveryType: value }))}
            onSaveHeader={saveHeader}
            onOpenDay={openDay}
            onOpenDateSheet={() => setDateSheetOpen(true)}
            onDeleteSession={() => setDeleteModalOpen(true)}
            serviceDateError={serviceDateError}
            onServiceDateChange={handleServiceDateChange}
            onFieldChange={setField}
            onToggleMulti={toggleMulti}
            onSignatureChange={setMomSignature}
            onNextPage={() => navigateTo("day", {
                mode: "push",
                day,
                pageIdx: editing ? DAY_PAGES.length - 1 : pageIdx + 1,
            })}
            onOpenSubmitModal={() => setSubmitModalOpen(true)}
            onEditSection={(sectionIndex) => navigateTo("day", {
                mode: "push",
                day,
                pageIdx: sectionIndex,
            })}
            slots={{
                submitModal: (
                    <ApprovalTwoButtonModal
                        pendingDisplay="text"
                        open={submitModalOpen}
                        onOpenChange={setSubmitModalOpen}
                        data-component="mobile_service-record_submit-modal"
                        title="제출하시겠어요?"
                        description={`확인하면 ${dayRecordLabel}이 ${editing ? "수정 제출" : "제출"}됩니다. 제출하시겠어요?`}
                        isDescriptionVisuallyHidden={false}
                        cancelLabel="취소"
                        approvalLabel="확인"
                        pendingLabel="제출 중…"
                        isPending={busy}
                        onApprove={submitDay}
                    />
                ),
                serviceDateSheet: dateSheetOpen && ctx ? (
                    <ServiceDateSheet
                        data-component="mobile_service-record_wizard_service-date-sheet"
                        babyLabel={babyLabel}
                        context={ctx}
                        day={day}
                        value={(draft._date as string) || defaultDate(day)}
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
                        open={deleteModalOpen}
                        onOpenChange={(open) => { if (!busy) setDeleteModalOpen(open); }}
                        title={deleteQuestion}
                        description={`기록과 고객 서명이 모두 삭제됩니다. ${deleteQuestion}`}
                        isDescriptionVisuallyHidden={false}
                        cancelLabel="취소"
                        approvalLabel="삭제"
                        approvalVariant="destructive"
                        isPending={busy}
                        onApprove={deleteSession}
                    />
                ),
                errorNotification: (
                    <NotificationOneButtonModal
                        open={errorNotificationMessage !== null}
                        onOpenChange={(open) => {
                            if (!open && !pendingWrite.current) setErrorNotificationMessage(null);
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
                if (!busyRef.current && !pendingWrite.current) move?.();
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

function makeSessionDraft(session: ServiceRecordContext["sessions"][number]) {
    return {
        _date: session.serviceDate.slice(0, 10),
        ...(session.answers ?? {}),
        etcService: session.etcService ?? "",
        notes: session.notes ?? "",
        paymentConfirmed: Boolean(session.paymentConfirmed),
    };
}

function isBundleContext(data: TokenServiceRecordContext | null): data is TokenServiceRecordContext {
    return data !== null && typeof data === "object" && Number.isSafeInteger(data.totalSessions) && data.totalSessions >= 0
        && (data.header === null || (typeof data.header === "object" && !Array.isArray(data.header)))
        && Array.isArray(data.sessions) && data.sessions.every((session) =>
            session && Number.isSafeInteger(session.sessionIndex) && session.sessionIndex > 0
            && session.sessionIndex <= data.totalSessions && typeof session.locked === "boolean"
            && typeof session.serviceDate === "string");
}

function initializeUnlockedDraft(
    day: number,
    { sessions, termination }: ServiceRecordContext,
    storedDraft?: Record<string, unknown>,
): Record<string, unknown> {
    const session = sessions.find((row) => row.sessionIndex === day);
    const serverDraft: Record<string, unknown> = {
        _date: "",
        ...DEFAULT_DAILY_ANSWERS,
        etcService: "",
        notes: "",
        paymentConfirmed: false,
        ...(session ? makeSessionDraft(session) : {}),
    };
    if (!storedDraft) return serverDraft;
    const restoredDraft = { ...serverDraft, ...storedDraft };
    if (termination && typeof restoredDraft._date === "string" && restoredDraft._date > termination.day) {
        restoredDraft._date = "";
    }
    return restoredDraft;
}
