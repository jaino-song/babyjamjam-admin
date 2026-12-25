"use client";

import { normalizeApiError, type NormalizedApiError } from "@babyjamjam/shared";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
    DAY_PAGES,
    DEFAULT_DAILY_ANSWERS,
} from "@babyjamjam/service-record-ui";
import type { HolidayYearPayload } from "@babyjamjam/shared/utils/holiday-calendar";
import type {
    ServiceRecordContext,
    ServiceRecordSession,
} from "@babyjamjam/service-record-ui";

import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import { NotificationOneButtonModal } from "@/components/app/ui/NotificationOneButtonModal";
import { ToastAction } from "@/components/ui/toaster";
import { toast } from "@/hooks/use-toast";
import { MobileServiceRecordWizard } from "@/components/app/service-record/ServiceRecordWizard";
import { GAP_ROOM, ORDER_AFTER, ORDER_BEFORE, ServiceDateSheet } from "@/components/app/service-record/screen/ServiceDateSheet";
import { ServiceRecordCalendarBanner } from "@/components/app/service-record/ServiceRecordCalendarBanner";
import { ServiceRecordTerminationBanner } from "@/components/app/service-record/ServiceRecordTerminationBanner";
import { useTokenBusinessDayCalendar } from "@/hooks/useTokenBusinessDayCalendar";
import { type ServiceDayPolicy } from "@/lib/date/business-days";
import { verifiedServiceRecordBabyLabel } from "@/lib/service-records/baby-display";
import { sessionInsertionHeaders } from "@/lib/service-records/insertion-marker";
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

const MOM_APPROVAL_APPROVED = "approved";
const AUTH_LOST_PHONE_NOTICE = "안전을 위해 휴대폰 번호를 다시 확인해 주세요.";
const INSERTION_REFRESH_NOTICE = "회차 순서가 바뀌었어요. 새로고침한 뒤 회차와 날짜를 다시 확인해 주세요.";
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

interface StoredSessionDraft {
    pageIdx: number;
    draft: Record<string, unknown>;
    revision?: number;
    recoverable?: boolean;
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

type InsertionMarker = string | null;
// Public context already includes these identifiers on persisted day rows.
type TokenSession = ServiceRecordSession & { id?: string; serviceRecordCaseId?: string | null };
type SessionForm = { day: number; marker: InsertionMarker; editing: boolean; session?: TokenSession };
// The object identifies the active edit, while draftRevision survives history and storage reads.
type SessionEdit = {
    form: SessionForm;
    draftRevision: number;
    draft: Record<string, unknown>;
    recovering: boolean;
    signedChanges?: Record<string, unknown>;
};
type SessionWrite = {
    edit: SessionEdit;
    deleting: boolean;
    storedDraft: StoredSessionDraft | undefined;
    signedDraft: StoredSignedDraft | null;
    firstSubmission?: {
        context: TokenServiceRecordContext;
        lateDraft?: StoredSessionDraft;
        savedIdentity?: string | null;
        savedDraftRevision?: number;
    };
};

// The stable row key finds the draft after renumbering. Its marker records where it was written.
type StoredSignedDraft = { marker: InsertionMarker; revision: number; draft: Record<string, unknown> };

function recordIdentity(row: unknown): string | null {
    if (!row || typeof row !== "object" || !("serviceRecordCaseId" in row) || !("id" in row)) return null;
    const { serviceRecordCaseId, id } = row;
    if (typeof serviceRecordCaseId !== "string" || !serviceRecordCaseId || typeof id !== "string" || !id) return null;
    return `${serviceRecordCaseId}:${id}`;
}

function signedRecordIdentity(session?: TokenSession): string | null {
    return session?.locked ? recordIdentity(session) : null;
}

function sameSignedRecord(before?: TokenSession, after?: TokenSession): boolean {
    const identity = signedRecordIdentity(before);
    return before === after || (identity !== null && identity === signedRecordIdentity(after));
}

function signedDraftKey(token: string, session?: TokenSession): string | null {
    const identity = signedRecordIdentity(session);
    return identity ? signedDraftStorageKey(token, identity) : null;
}

function signedDraftStorageKey(token: string, identity: string): string {
    return `${SIGNED_DRAFT_STORAGE_PREFIX}:${token}:${identity}`;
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

function readSignedDraft(token: string, session?: TokenSession): StoredSignedDraft | null {
    return readSignedDraftAtKey(signedDraftKey(token, session));
}

function writeSignedDraft(key: string, value: StoredSignedDraft): boolean {
    try {
        window.sessionStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        // The current wizard history can still retain the edit in memory.
        return false;
    }
}

// The unsuffixed key is the pre-insertion namespace, including legacy drafts.
// Keep older namespaces in this tab, without ever overlaying them on renumbered rows.
const draftStorageKey = (token: string, marker: InsertionMarker) =>
    marker === null ? `${DRAFT_STORAGE_PREFIX}:${token}` : `${DRAFT_STORAGE_PREFIX}:${token}:${marker}`;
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
const writeStoredFormState = (key: string, value: StoredFormState) => {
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

function removeStoredSessionDraft(key: string, stored: StoredFormState, day: number): void {
    const drafts = { ...stored.drafts };
    delete drafts[day];
    if (Object.keys(drafts).length === 0) clearStoredFormState(key);
    else writeStoredFormState(key, { header: stored.header, drafts });
}

function completeStoredSessionDraft(key: string, write: SessionWrite, clearCoveredDraft: boolean): void {
    const { day } = write.edit.form;
    const stored = readStoredFormState(key);
    const latest = stored?.drafts?.[day];
    if (!latest) return;
    const covered = write.storedDraft;
    const isCovered = covered && covered.revision === latest.revision
        && (latest.revision !== undefined || JSON.stringify(covered.draft) === JSON.stringify(latest.draft));
    if (write.firstSubmission) {
        // A successful first submit retires the slot copy, even if its response lacks an identity.
        if (isCovered || (latest.revision !== undefined && latest.revision === write.firstSubmission.lateDraft?.revision)) {
            removeStoredSessionDraft(key, stored, day);
        }
        return;
    }
    if (!isCovered) {
        writeStoredFormState(key, {
            header: stored.header, drafts: { ...stored.drafts, [day]: { ...latest, recoverable: true } },
        });
        return;
    }
    if (clearCoveredDraft) removeStoredSessionDraft(key, stored, day);
}

function isRecordFinalizedStatus(recordStatus?: string | null): boolean {
    return Boolean(recordStatus && FINALIZED_RECORD_STATUSES.has(recordStatus));
}

/**
 * The token context plus the client's service days. The backend adds `serviceDays` to the context
 * after this UI package's shared type was written; it is optional, so an older context is unchanged.
 */
type TokenServiceRecordContext = Omit<ServiceRecordContext, "sessions"> & {
    sessions: TokenSession[];
    serviceDays?: ServiceDayPolicy;
    insertionMarker?: InsertionMarker;
};

function markerOf(context: TokenServiceRecordContext): InsertionMarker {
    return context.insertionMarker ?? null;
}

function changedDraftFields(draft: Record<string, unknown>, ...baselines: Record<string, unknown>[]) {
    return Object.fromEntries(Object.entries(draft).filter(([key, value]) =>
        baselines.every((baseline) => JSON.stringify(value) !== JSON.stringify(baseline[key])),
    ));
}

function storeLateSubmissionDraft(token: string, write: SessionWrite, lateDraft: StoredSessionDraft) {
    const submission = write.firstSubmission;
    const identity = submission?.savedIdentity;
    const revision = lateDraft.revision ?? 0;
    if (!identity || revision <= write.edit.draftRevision) return;
    const key = signedDraftStorageKey(token, identity);
    const previous = readSignedDraftAtKey(key);
    if (previous && previous.revision >= revision) return;
    const draft = changedDraftFields(lateDraft.draft, write.edit.draft);
    const marker = write.edit.form.marker;
    if (Object.keys(draft).length === 0) {
        if (previous && previous.revision === submission.savedDraftRevision && previous.marker === marker) {
            clearStoredFormState(key);
        }
    } else if (writeSignedDraft(key, { marker, revision, draft })) {
        submission.savedDraftRevision = revision;
    }
}

function carryDraftAcrossSessionDelete(
    token: string, write: SessionWrite, previous: TokenServiceRecordContext, context: TokenServiceRecordContext,
    locked: ReadonlySet<number>,
) {
    const { form: { day, marker, session }, draftRevision, draft: sentDraft } = write.edit;
    if (marker !== markerOf(previous) || marker !== markerOf(context)
        || previous.babyId !== context.babyId || previous.client?.id !== context.client?.id) return;
    // The link owns the case when no rows remain. Any returned case IDs must also match.
    const caseId = session?.serviceRecordCaseId ?? previous.sessions.find((row) => row.serviceRecordCaseId)?.serviceRecordCaseId;
    if (caseId && context.sessions.some((row) => row.serviceRecordCaseId && row.serviceRecordCaseId !== caseId)) return;

    const slot = context.sessions.find((row) => row.sessionIndex === day);
    const slotKey = draftStorageKey(token, marker);
    const stored = readStoredFormState(slotKey);
    const slotDraft = stored?.drafts?.[day];
    const rowKey = signedDraftKey(token, session);
    if (!rowKey || slot || context.sessions.some((row) => row.id === session?.id)
        || !openSessionIndexes(locked, context.totalSessions).includes(day)) return;
    const latest = readSignedDraft(token, session);
    if (!latest || latest.marker !== marker
        || latest.revision <= Math.max(draftRevision, write.signedDraft?.revision ?? 0)
        || latest.revision <= (slotDraft?.revision ?? 0)) return;
    const draft = changedDraftFields(latest.draft,
        sentDraft, initializeDraft(day, previous), write.signedDraft?.draft ?? EMPTY_DRAFT,
    );
    if (Object.keys(draft).length > 0 && !writeStoredFormState(slotKey, {
        ...stored, drafts: { ...stored?.drafts, [day]: { pageIdx: 0, revision: latest.revision, draft } },
    })) return;
    clearStoredFormState(rowKey);
}

function isInsertionConflict(status: number, body: unknown): boolean {
    return status === 409 && !!body && typeof body === "object" && "code" in body
        && body.code === "REQUEST_CONFLICT" && "errors" in body && Array.isArray(body.errors)
        && body.errors.some((error: unknown) => !!error && typeof error === "object"
            && "pointer" in error && error.pointer === "/insertionMarker");
}

type Screen = "loading" | "invalid" | "load-failed" | "phone" | "service" | "overview" | "day" | "done";
type HistoryMode = "none" | "push" | "replace";

type ReadRun = { isCurrent: () => boolean; wait: (ms: number) => Promise<void> };
type ReadControl = { generation: number; cancelWait?: () => void };
type GetTimeoutReason = () => DOMException | undefined;
type FailedLoad = { historyMode: HistoryMode; afterWrite: boolean; sessionWrite?: SessionWrite };
type ReadResult<T> =
    | { kind: "ok"; data: T }
    | { kind: "definitive"; status: number; data: T | null }
    | { kind: "exhausted" }
    | { kind: "stopped" };

function beginRead(control: ReadControl, isAlive: () => boolean): ReadRun {
    const generation = ++control.generation;
    control.cancelWait?.();
    return {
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
): Promise<{ status: number; data: T | null }> {
    const controller = new AbortController();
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
    }
}

async function readWithRetry<T>(
    path: string,
    request: (path: string, init: RequestInit, getTimeoutReason: GetTimeoutReason) => Promise<Response>,
    run: ReadRun,
): Promise<ReadResult<T>> {
    for (let retry = 0; run.isCurrent(); retry++) {
        const controller = new AbortController();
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
    const state = screen === "day" && form ? {
        serviceRecordInsertionMarker: form.marker,
        serviceRecordSignedRow: signedRecordIdentity(form.session),
    } : null;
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
    const mounted = useRef(false);
    const readControl = useRef<ReadControl>({ generation: 0 });
    const contextIsStale = useRef(false);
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
    const reloadingSessionWrite = useRef<SessionWrite | undefined>(undefined);
    const editing = form?.editing ?? false;
    const [clientSignature, setMomSignature] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [submitConfirmation, setSubmitConfirmation] = useState<SessionForm | null>(null);
    const [errorNotificationMessage, setErrorNotificationMessage] = useState<string | null>(null);
    const [dateSheetOpen, setDateSheetOpen] = useState(false);
    const [deleteConfirmation, setDeleteConfirmation] = useState<SessionForm | null>(null);
    const [recoveryForm, setRecoveryForm] = useState<SessionForm | null>(null);
    const [serviceDateError, setServiceDateError] = useState<string | null>(null);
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
        setSubmitConfirmation(null);
        setDateSheetOpen(false);
        setDeleteConfirmation(null);
        setRecoveryForm(null);
        setServiceDateError(null);
        if (nextScreen !== "day" && !options.keepForm) replaceEdit(null);
        if (options.day !== undefined) setDay(options.day);
        if (options.pageIdx !== undefined) setPageIdx(options.pageIdx);
        if (options.mode && options.mode !== "none") {
            writeWizardHistory(nextScreen, options.mode, options.day, options.pageIdx, activeEdit.current?.form);
        }
    }, [replaceEdit]);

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
            && canUseLocalContext(ctx) && origin.marker === markerOf(ctx);
    }

    const activateForm = useCallback((
        day: number,
        context: TokenServiceRecordContext,
        editing: boolean,
        storedDraft?: StoredSessionDraft,
        historyEdit?: SessionEdit,
    ) => {
        const session = context.sessions.find((row) => row.sessionIndex === day);
        const form = { day, marker: markerOf(context), editing, session };
        const write = reloadingSessionWrite.current;
        const submission = write?.firstSubmission;
        // The slot copy was retired by POST. Only the pending reload can reopen its original form.
        const pendingDraft = !editing && submission?.savedIdentity && write === pendingSessionWrite.current
            && submission.context === context && context === currentContext.current
            && write.edit.form.day === day && write.edit.form.marker === form.marker
            ? submission.lateDraft ?? { draft: write.edit.draft, revision: write.edit.draftRevision }
            : undefined;
        const revision = historyEdit?.draftRevision ?? pendingDraft?.revision ?? storedDraft?.revision ?? 0;
        nextRevision.current = Math.max(nextRevision.current, revision);
        const signedChanges = historyEdit?.signedChanges;
        const savedChanges = signedChanges ? { draft: signedChanges } : pendingDraft ?? storedDraft;
        replaceEdit({
            form, draftRevision: revision, signedChanges,
            draft: historyEdit?.recovering ? historyEdit.draft : initializeDraft(day, context, savedChanges),
            recovering: historyEdit?.recovering ?? Boolean(!editing && storedDraft?.recoverable),
        });
        setMomSignature(null);
        return form;
    }, [replaceEdit]);

    const api = useCallback(
        async (
            path: string,
            init: RequestInit = {},
            includeJsonHeaders = true,
            getTimeoutReason?: GetTimeoutReason,
        ) => {
            const requestContext = getServiceRecordRequestContext(path, init.method ?? "GET");

            try {
                const url = `/api/service-record/${token}${path}`;
                const response = includeJsonHeaders
                    ? await fetch(url, {
                        ...init,
                        headers: {
                            "Content-Type": "application/json",
                            ...(init.headers ?? {}),
                        },
                    })
                    : await (init.signal ? fetch(url, { signal: init.signal }) : fetch(url));

                captureServiceRecordResponseError(response, requestContext);
                return response;
            } catch (error) {
                captureServiceRecordError(getTimeoutReason?.() ?? error, requestContext);
                throw error;
            }
        },
        [token],
    );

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
        replaceContext(null);
        setPhoneNotice(null);
        setErrorNotificationMessage(null);
        setBusy(false);
        setInvalidReason("unavailable");
        navigateTo("invalid", { mode: "replace" });
    }, [navigateTo, replaceContext]);

    const closesAt = ctx?.termination?.closesAt;
    useEffect(() => {
        const cutoff = closesAt ? Date.parse(closesAt) : NaN;
        if (!Number.isFinite(cutoff)) return;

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
    }, [closesAt, recheckLinkUnavailable, showUnavailable]);

    const redirectAfterAuthLoss = useCallback(async (
        mode: HistoryMode,
        notice: string | null = null,
        isCurrent?: () => boolean,
    ) => {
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
    }, [navigateTo, recheckLinkUnavailable, replaceContext, showUnavailable]);

    const applyLoadedContext = useCallback((data: TokenServiceRecordContext, mode: HistoryMode, sessionWrite?: SessionWrite) => {
        const previous = currentContext.current;
        const currentEdit = activeEdit.current;
        const currentForm = currentEdit?.form;
        const locked = new Set(data.sessions.filter((session) => session.locked).map((session) => session.sessionIndex));
        const finalized = isRecordFinalizedStatus(data.recordStatus);
        if (!sessionWrite || !previous || markerOf(previous) !== markerOf(data) || finalized) {
            signedHistoryEdits.current.clear();
        }
        if (sessionWrite?.deleting && previous && data.header && !finalized) {
            carryDraftAcrossSessionDelete(token, sessionWrite, previous, data, locked);
        }
        if (sessionWrite && currentForm && currentForm.marker === markerOf(data)
            && currentEdit !== sessionWrite.edit
            && !(sessionWrite.firstSubmission && currentForm.day === sessionWrite.edit.form.day)
            && data.header && !finalized
            && (currentForm.editing
                ? locked.has(currentForm.day) && sameSignedRecord(currentForm.session, data.sessions.find((row) => row.sessionIndex === currentForm.day))
                : openSessionIndexes(locked, data.totalSessions).includes(currentForm.day))) {
            const savedForm = sessionWrite.edit.form;
            if (!sessionWrite.deleting && !currentEdit.recovering && currentForm.editing && savedForm.editing
                && currentForm.day === savedForm.day && sameSignedRecord(currentForm.session, savedForm.session)) {
                // The reopened form started from the old row. Carry only its edited fields onto the saved row.
                const changes = currentEdit.signedChanges;
                replaceEdit({
                    ...currentEdit,
                    draft: initializeDraft(currentForm.day, data, changes ? { draft: changes } : undefined),
                });
            }
            // Reconcile the server copy without reinitializing another edit or its history entry.
            replaceContext(data);
            setScreen("day");
            setLoadFailedAfterWrite(false);
            return;
        }
        const key = draftStorageKey(token, markerOf(data));
        const stored = readStoredFormState(key);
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
            || data.sessions.some((session) => readSignedDraft(token, session) !== null)
        );
        if (allSubmitted && !hasRecoverableDraft) {
            navigateTo("done", { mode });
        } else {
            navigateTo(data.header ? "overview" : "service", { mode });
        }
        if (previous && markerOf(previous) !== markerOf(data)) {
            setErrorNotificationMessage(INSERTION_REFRESH_NOTICE);
        }
    }, [navigateTo, replaceContext, replaceEdit, token]);

    const isVerifiedScreen = screen === "service" || screen === "overview" || screen === "day" || screen === "done";
    const shouldRefreshContext = isVerifiedScreen && ctx !== null && !ctx.termination;
    useLayoutEffect(() => {
        if (!shouldRefreshContext) return;

        let active = true;
        let midnightTimer: number;
        let midnightRecheckTimer: number;
        let midnightRefreshPending = false;

        async function fetchContext() {
            const generation = contextGeneration.current;
            // A normal context load takes precedence, including while a link re-check is pending.
            const isCurrent = () => active && !closed.current && generation === contextGeneration.current;
            try {
                const { status, data } = await readOnce<TokenServiceRecordContext>(
                    "/context", (path, init, getTimeoutReason) => api(path, init, true, getTimeoutReason), isCurrent,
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
            if (!active || closed.current || contextIsStale.current || refreshingContext.current) return;
            refreshingContext.current = fetchContext().finally(() => {
                refreshingContext.current = null;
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

        const timer = window.setInterval(refreshOnReturn, CONTEXT_REFRESH_INTERVAL_MS);
        scheduleMidnightRefresh();
        document.addEventListener("visibilitychange", refreshWhenVisible);
        window.addEventListener("focus", refreshOnReturn);
        return () => {
            active = false;
            midnightRefreshPending = false;
            window.clearInterval(timer);
            window.clearTimeout(midnightTimer);
            window.clearTimeout(midnightRecheckTimer);
            document.removeEventListener("visibilitychange", refreshWhenVisible);
            window.removeEventListener("focus", refreshOnReturn);
        };
    }, [api, applyLoadedContext, redirectAfterAuthLoss, replaceContext, shouldRefreshContext]);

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
    const loadContext = useCallback(async (
        historyMode: HistoryMode = "replace",
        { afterWrite = false, run, sessionWrite }: { afterWrite?: boolean; run?: ReadRun; sessionWrite?: SessionWrite } = {},
    ) => {
        if (closed.current) return null;
        contextGeneration.current += 1;
        if (afterWrite) contextIsStale.current = true;
        reloadingSessionWrite.current = afterWrite && !run ? sessionWrite : undefined;
        const readRun = run ?? beginRead(readControl.current, () => mounted.current && !closed.current);
        const result = await readWithRetry<TokenServiceRecordContext>(
            "/context", (path, init, getTimeoutReason) => api(path, init, true, getTimeoutReason), readRun,
        );
        if (!readRun.isCurrent() || result.kind === "stopped") return null;
        reloadingSessionWrite.current = undefined;
        // A navigation during the reload owns the current history entry.
        const sessionWriteFormIsCurrent = sessionWrite?.edit === activeEdit.current;
        const settledHistoryMode = sessionWrite && !sessionWriteFormIsCurrent ? "replace" : historyMode;
        if (result.kind === "exhausted") {
            navigateTo("load-failed", {
                failedLoad: { historyMode: settledHistoryMode, afterWrite, sessionWrite },
                keepForm: Boolean(sessionWrite),
            });
            return null;
        }
        if (result.kind === "definitive") {
            const authLost = result.status === 401 || result.status === 403;
            if (afterWrite && authLost) {
                await redirectAfterAuthLoss(settledHistoryMode, null, readRun.isCurrent);
                return null;
            }
            replaceContext(null);
            navigateTo(authLost ? "phone" : "invalid", { mode: settledHistoryMode });
            return null;
        }
        failedLoad.current = { historyMode: settledHistoryMode, afterWrite: false };
        applyLoadedContext(result.data, settledHistoryMode, sessionWrite);
        return { sessionWriteFormIsCurrent };
    }, [api, applyLoadedContext, navigateTo, redirectAfterAuthLoss, replaceContext]);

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
            if (result.kind !== "ok" || !data?.valid) {
                setInvalidReason(data?.reason === "not_found" ? "not_found" : "unavailable");
                navigateTo("invalid", { mode: historyMode });
                return;
            }
            try {
                await loadContext(historyMode, { afterWrite, run, sessionWrite });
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
            control.cancelWait?.();
        };
    }, [api, loadContext, navigateTo, token]);

    useEffect(() => {
        const handlePopState = () => {
            const pathToken = /^\/service-record\/([^/]+)\/?$/.exec(window.location.pathname)?.[1];
            if (!ctx || !canUseLocalContext(ctx)
                || !pathToken || normalizeServiceRecordLinkToken(pathToken) !== token) return;
            const target = readWizardHistory();
            if (!target) return;

            if (target.screen === "phone") {
                if (ctx?.header) navigateTo("overview", { mode: "replace" });
                else navigateTo("phone", { mode: "none" });
                return;
            }
            if (target.screen === "service") {
                if (ctx?.header) navigateTo("overview", { mode: "replace" });
                else navigateTo("service", { mode: "none" });
                return;
            }
            if (target.screen === "overview") {
                navigateTo(ctx?.header ? "overview" : "service", { mode: ctx?.header ? "none" : "replace" });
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
            let recovery: SessionForm | null = null;
            if (current?.form.day === targetDay && current.form.marker === marker && current.form.editing === isLockedSession) {
                replaceEdit({ ...current, form: { ...current.form } });
                setMomSignature(null);
            } else {
                const stored = readStoredFormState(draftStorageKey(token, marker))?.drafts?.[targetDay];
                const cached = signedHistoryEdits.current.get(targetDay);
                const historyEdit = isLockedSession && cached?.form.marker === marker
                    && sameSignedRecord(cached.form.session, session)
                    && (window.history.state?.serviceRecordSignedRow ?? null) === signedRecordIdentity(session)
                    ? cached : undefined;
                const origin = activateForm(targetDay, ctx, isLockedSession, isLockedSession ? undefined : stored, historyEdit);
                if (isLockedSession && !historyEdit && (stored?.recoverable || readSignedDraft(token, session))) {
                    recovery = origin;
                }
            }
            navigateTo("day", {
                mode: "none",
                day: targetDay,
                pageIdx: targetPageIdx,
            });
            if (recovery) setRecoveryForm(recovery);
        };

        window.addEventListener("popstate", handlePopState);
        return () => window.removeEventListener("popstate", handlePopState);
    }, [activateForm, canUseLocalContext, ctx, navigateTo, replaceEdit, token]);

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
    function handleAuthLost(res: Response): boolean {
        if (res.status !== 401 && res.status !== 403) return false;
        contextGeneration.current += 1;
        contextIsStale.current = true;
        replaceEdit(null);
        setDateSheetOpen(false);
        setSubmitConfirmation(null);
        setDeleteConfirmation(null);
        setErrorNotificationMessage(null);
        void redirectAfterAuthLoss("replace", AUTH_LOST_PHONE_NOTICE);
        return true;
    }

    async function refreshAfterInsertionConflict() {
        contextIsStale.current = true;
        navigateTo("loading");
        if (await loadContext("replace")) setErrorNotificationMessage(INSERTION_REFRESH_NOTICE);
    }
    async function submitPhone() {
        if (phone.replace(/\D/g, "").length < 10) { setPhoneError("휴대폰 번호를 입력해 주세요."); return; }
        setBusy(true); setPhoneError(null); setPhoneFieldError(null);
        try {
            const res = await api("/verify", {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }),
            });
            if (!res.ok) throw new Error(`Phone verification failed with status ${res.status}`);
            const data = await res.json();
            if (!mounted.current || closed.current) return;
            if (data?.ok === true) {
                setPhoneNotice(null);
                await loadContext("push");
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
        } finally { setBusy(false); }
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
        const { day, marker } = edit.form;
        const key = draftStorageKey(token, marker);
        const stored = readStoredFormState(key);
        const sessionDraft = {
            pageIdx, draft: edit.draft, revision: edit.draftRevision,
            ...(edit.recovering || stored?.drafts?.[day]?.recoverable ? { recoverable: true } : {}),
        };
        const write = pendingSessionWrite.current;
        const submission = write?.firstSubmission;
        if (submission && submission.context === currentContext.current
            && write.edit.form.day === day && write.edit.form.marker === marker) {
            if (edit.draftRevision > write.edit.draftRevision && edit.draftRevision >= (submission.lateDraft?.revision ?? 0)) {
                submission.lateDraft = sessionDraft;
            }
            if (submission.savedIdentity !== undefined) {
                storeLateSubmissionDraft(token, write, sessionDraft);
                return;
            }
        }
        writeStoredFormState(key, { header, drafts: { ...stored?.drafts, [day]: sessionDraft } });
    }, [header, token]);

    useLayoutEffect(() => {
        if (screen === "service" && ctx && !contextIsStale.current && ctx === currentContext.current) {
            const key = draftStorageKey(token, markerOf(ctx));
            writeStoredFormState(key, { ...(readStoredFormState(key) ?? {}), header });
            return;
        }
        const current = activeEdit.current;
        if (screen === "day" && current && current.form === form && (!editing || current.recovering)) {
            const written = reloadingSessionWrite.current?.edit;
            // Moving between steps can persist the page index. The covered revision was already saved.
            if (written && written.form.day === form.day && written.form.marker === form.marker
                && written.draftRevision === current.draftRevision) return;
            persistSessionDraft(current, pageIdx);
        }
    }, [ctx, editing, form, header, pageIdx, persistSessionDraft, screen, token]);

    async function saveHeader() {
        if (!ctx || !matchesContext(markerOf(ctx))) return;
        const key = draftStorageKey(token, markerOf(ctx));
        setBusy(true);
        try {
            const request = { method: "PUT", body: JSON.stringify(header) };
            let response: Response;
            try {
                response = await api("/header", request);
            } catch {
                if (mounted.current && !closed.current) setErrorNotificationMessage("저장됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 저장해 주세요.");
                return;
            }
            if (!mounted.current || closed.current) return;
            if (!response.ok) {
                if (handleAuthLost(response)) return;
                const body: unknown = await response.json().catch(() => ({}));
                if (!mounted.current || closed.current) return;
                setErrorNotificationMessage(problemMessage(response.status, body, "기본정보 저장에 실패했어요."));
                return;
            }
            clearStoredFormState(key);
            await loadContext("replace", { afterWrite: true });
        } finally { setBusy(false); }
    }

    function openDay(d: number, editExisting = false) {
        if (!ctx || !canUseLocalContext(ctx) || d < 1 || d > ctx.totalSessions
            || isRecordFinalizedStatus(ctx.recordStatus)) return;
        const marker = markerOf(ctx);
        const session = ctx.sessions.find((row) => row.sessionIndex === d);
        const shouldEdit = editExisting || Boolean(session?.locked);
        if (shouldEdit && !session?.locked) return;
        if (!shouldEdit && !openDays().includes(d)) return;
        setServiceDateError(null);

        const stored = readStoredFormState(draftStorageKey(token, marker))?.drafts?.[d];
        const storedDraft = shouldEdit ? undefined : stored;
        const initialPageIdx = shouldEdit ? DAY_PAGES.length - 1
            : Math.min(Math.max(storedDraft?.pageIdx ?? 0, 0), DAY_PAGES.length - 1);
        signedHistoryEdits.current.delete(d);
        const origin = activateForm(d, ctx, shouldEdit, storedDraft);
        navigateTo("day", { mode: "push", day: d, pageIdx: initialPageIdx });
        if (shouldEdit && (stored?.recoverable || readSignedDraft(token, session))) setRecoveryForm(origin);
    }

    function persistSignedEdit(edit: SessionEdit) {
        signedHistoryEdits.current.set(edit.form.day, edit);
        const key = signedDraftKey(token, edit.form.session);
        return Boolean(key && edit.signedChanges
            && writeSignedDraft(key, { marker: edit.form.marker, revision: edit.draftRevision, draft: edit.signedChanges }));
    }

    function restoreDraft(origin: SessionForm | null) {
        const current = activeEdit.current;
        if (!current || !canEditLocalForm(origin) || !ctx || isRecordFinalizedStatus(ctx.recordStatus)) return;
        const slotKey = draftStorageKey(token, origin.marker);
        const stored = readStoredFormState(slotKey);
        const slotDraft = stored?.drafts?.[origin.day];
        const signedDraft = readSignedDraft(token, origin.session);
        setRecoveryForm(null);
        if (signedDraft) {
            const restored = {
                ...current,
                signedChanges: signedDraft.draft,
                draftRevision: Math.max(nextRevision.current, signedDraft.revision) + 1,
                draft: initializeDraft(origin.day, ctx, signedDraft),
            };
            nextRevision.current = restored.draftRevision;
            persistSignedEdit(restored);
            replaceEdit(restored);
            return;
        }
        if (!stored || !slotDraft?.recoverable) return;
        const restored: SessionEdit = {
            ...current,
            recovering: true,
            draftRevision: Math.max(nextRevision.current, slotDraft.revision ?? 0) + 1,
            draft: initializeDraft(origin.day, ctx, slotDraft),
        };
        nextRevision.current = restored.draftRevision;
        if (signedRecordIdentity(origin.session)) {
            // Older slot drafts can still be recovered once, then follow the signed row.
            const signedEdit = { ...restored, recovering: false, signedChanges: changedDraftFields(restored.draft, current.draft) };
            if (persistSignedEdit(signedEdit)) {
                removeStoredSessionDraft(slotKey, stored, origin.day);
                replaceEdit(signedEdit);
                return;
            }
        }
        persistSessionDraft(restored, pageIdx);
        if (origin.editing) signedHistoryEdits.current.set(origin.day, restored);
        replaceEdit(restored);
    }

    function beginSessionWrite(edit: SessionEdit, deleting = false): SessionWrite {
        const { day, marker } = edit.form;
        const storedDraft = readStoredFormState(draftStorageKey(token, marker))?.drafts?.[day];
        const signedDraft = readSignedDraft(token, edit.form.session);
        nextRevision.current = Math.max(nextRevision.current, storedDraft?.revision ?? 0, signedDraft?.revision ?? 0);
        const context = currentContext.current;
        const write: SessionWrite = { edit, deleting, storedDraft, signedDraft };
        if (!deleting && !edit.form.editing && context) write.firstSubmission = { context };
        pendingSessionWrite.current = write;
        return write;
    }

    function isWriteFormCurrent(write: SessionWrite): boolean {
        return write.edit === activeEdit.current && matchesContext(write.edit.form.marker);
    }

    function reconcileSessionWrite(write: SessionWrite, clearCoveredDraft: boolean) {
        const formIsCurrent = isWriteFormCurrent(write);
        const { form: origin, signedChanges, draftRevision } = write.edit;
        if (!write.firstSubmission) {
            completeStoredSessionDraft(draftStorageKey(token, origin.marker), write, clearCoveredDraft);
        }
        const signedKey = signedDraftKey(token, origin.session);
        const latest = readSignedDraft(token, origin.session);
        const covered = write.signedDraft;
        if (signedKey && latest && covered && latest.revision === covered.revision && latest.marker === covered.marker
            && (write.deleting || (signedChanges && latest.revision === draftRevision && latest.marker === origin.marker))) {
            clearStoredFormState(signedKey);
        }
        const cached = signedHistoryEdits.current.get(origin.day);
        if (cached && cached.form.marker === origin.marker && cached.draftRevision === draftRevision
            && sameSignedRecord(cached.form.session, origin.session)) {
            signedHistoryEdits.current.delete(origin.day);
        }
        if (formIsCurrent) {
            setSubmitConfirmation(null);
            setDeleteConfirmation(null);
        }
        return {
            reload: loadContext(formIsCurrent ? "push" : "replace", { afterWrite: true, sessionWrite: write }),
            generation: contextGeneration.current,
        };
    }

    async function submitDay(origin: SessionForm | null) {
        const current = activeEdit.current;
        if (!current || !isCurrentForm(origin) || origin !== form || busy || pendingSessionWrite.current) return;
        const { day: submittedDay, marker } = origin;
        const generation = contextGeneration.current;
        const wasEditing = editing;
        const { draft } = current;
        const write = beginSessionWrite(current);
        const clearCoveredDraft = !wasEditing || current.recovering;
        const serviceDate = (draft["_date"] as string) ?? defaultDate(submittedDay);
        setBusy(true);
        try {
            const currentSession = ctx?.sessions.find((session) => session.sessionIndex === submittedDay);
            const body = {
                serviceDate,
                answers: Object.fromEntries(Object.entries(draft).filter(([k]) => !k.startsWith("_"))),
                etcService: (draft["etcService"] as string) ?? undefined,
                notes: (draft["notes"] as string) ?? undefined,
                paymentConfirmed: Boolean(draft["paymentConfirmed"]),
                momApproval: MOM_APPROVAL_APPROVED,
                ...(!currentSession?.clientSignature && clientSignature ? { clientSignature } : {}),
            };
            const request = { method: "POST", headers: sessionInsertionHeaders(marker), body: JSON.stringify(body) };
            let res: Response;
            try {
                res = await api(`/sessions/${submittedDay}/submit`, request);
            } catch {
                if (isWriteFormCurrent(write)) setErrorNotificationMessage("제출됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 제출해 주세요.");
                return;
            }
            if (!res.ok) {
                if (!isWriteFormCurrent(write)) return;
                if (handleAuthLost(res)) return;
                const e: unknown = await res.json().catch(() => ({}));
                if (!isWriteFormCurrent(write)) return;
                if (isInsertionConflict(res.status, e)) {
                    await refreshAfterInsertionConflict();
                    return;
                }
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
                    if (!editing) navigateTo("day", { mode: "replace", day: submittedDay, pageIdx: 0 });
                    setServiceDateError(serviceDateErrorMessage("serviceDateReason" in e ? e.serviceDateReason : undefined));
                    setSubmitConfirmation(null);
                } else if (problemCode(normalized, e) === "REQUEST_CONFLICT") {
                    setErrorNotificationMessage("이미 처리되었거나 수정할 수 없는 상태예요.");
                } else {
                    setErrorNotificationMessage(normalized.verified ? normalized.message : "제출에 실패했어요.");
                }
                return;
            }
            const submission = write.firstSubmission;
            if (submission) {
                const savedRow: unknown = await res.json().catch(() => null);
                if (!mounted.current || closed.current) return;
                const identity = recordIdentity(savedRow);
                const originalIdentity = recordIdentity(origin.session);
                const originalCase = submission.context.sessions.find((row) => row.serviceRecordCaseId)?.serviceRecordCaseId;
                const matchesSlot = savedRow && typeof savedRow === "object" && "sessionIndex" in savedRow
                    && savedRow.sessionIndex === submittedDay && "serviceRecordCaseId" in savedRow
                    && (!originalCase || originalCase === savedRow.serviceRecordCaseId);
                // Keep late edits under the saved row's key while any context reload is pending.
                submission.savedIdentity = matchesSlot && (!originalIdentity || originalIdentity === identity) ? identity : null;
                if (submission.lateDraft) storeLateSubmissionDraft(token, write, submission.lateDraft);
                completeStoredSessionDraft(draftStorageKey(token, marker), write, clearCoveredDraft);
            }
            // Back can retire the form while the write is still committing.
            if (!matchesContext(marker, generation)) return;
            const result = reconcileSessionWrite(write, clearCoveredDraft);
            if ((await result.reload)?.sessionWriteFormIsCurrent && wasEditing && matchesContext(marker, result.generation)) {
                toast({
                    variant: "success",
                    title: `${submittedDay}회차 수정이 저장됐어요`,
                    action: (
                        <ToastAction onClick={() => {
                            if (!activeEdit.current && matchesContext(marker, result.generation)) {
                                openDayRef.current(submittedDay, true);
                            }
                        }}>
                            기록 보기
                        </ToastAction>
                    ),
                });
            }
        } finally {
            pendingSessionWrite.current = null;
            setBusy(false);
        }
    }

    async function deleteSession(origin: SessionForm | null) {
        const current = activeEdit.current;
        if (!current || !isCurrentForm(origin) || origin !== form) return;
        const { day: deletedDay, marker } = origin;
        if (busy || pendingSessionWrite.current || !ctx?.sessions.some((row) => row.sessionIndex === deletedDay)) return;
        const generation = contextGeneration.current;
        const write = beginSessionWrite(current, true);
        setBusy(true);
        try {
            let res: Response;
            try {
                res = await api(`/sessions/${deletedDay}`, { method: "DELETE", headers: sessionInsertionHeaders(marker) });
            } catch {
                if (isWriteFormCurrent(write)) setErrorNotificationMessage("삭제됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.");
                return;
            }
            if (!res.ok) {
                if (!isWriteFormCurrent(write) || handleAuthLost(res)) return;
                const body: unknown = await res.json().catch(() => ({}));
                if (!isWriteFormCurrent(write)) return;
                if (isInsertionConflict(res.status, body)) {
                    await refreshAfterInsertionConflict();
                    return;
                }
                setErrorNotificationMessage(problemMessage(res.status, body, "기록을 삭제하지 못했어요."));
                return;
            }
            if (!matchesContext(marker, generation)) return;
            const result = reconcileSessionWrite(write, true);
            if ((await result.reload)?.sessionWriteFormIsCurrent && matchesContext(marker, result.generation)) {
                toast({ variant: "success", title: `${deletedDay}회차 기록을 삭제했어요` });
            }
        } catch {
            if (isWriteFormCurrent(write)) setErrorNotificationMessage("기록을 삭제하지 못했어요.");
        } finally {
            pendingSessionWrite.current = null;
            setBusy(false);
        }
    }

    const openDayRef = useRef(openDay);
    useLayoutEffect(() => { openDayRef.current = openDay; });

    function handleServiceDateChange(next: string) {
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
        const write = pendingSessionWrite.current;
        const writing = write?.edit.form;
        const next = {
            ...current,
            draft: { ...current.draft, [key]: value },
            draftRevision: ++nextRevision.current,
            recovering: current.recovering || (!write?.firstSubmission && !signedRecordIdentity(form.session)
                && writing?.day === form.day && writing.marker === form.marker),
        };
        if (form.editing) {
            next.signedChanges = { ...current.signedChanges, [key]: value };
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
        replaceEdit({ ...current });
        navigateTo("day", { mode: "push", day: form.day, pageIdx: nextPage });
    }

    const isRecordFinalized = isRecordFinalizedStatus(ctx?.recordStatus);
    const showCalendarNotice = ctx !== null
        && (screen === "overview" || screen === "day")
        && calendarError !== null;
    const termination = isVerifiedScreen ? ctx?.termination : undefined;
    const babyLabel = screen === "day" ? verifiedServiceRecordBabyLabel(ctx) : null;
    const dayRecordLabel = babyLabel ? `${babyLabel} ${day}회차 기록` : `${day}회차 기록`;
    const deleteQuestion = `${dayRecordLabel}을 삭제할까요?`;

    return (
        <>
        <MobileServiceRecordWizard
            data-component="mobile_service-record_wizard"
            screen={screen}
            phone={phone}
            phoneError={phoneError}
            phoneFieldError={phoneFieldError}
            phoneNotice={phoneNotice}
            invalidReason={invalidReason}
            loadFailedAfterWrite={loadFailedAfterWrite}
            onRetryLoad={() => { void openLink.current?.(failedLoad.current); }}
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
            onBack={() => window.history.back()}
            onHeaderChange={(key, value) => setHeader((current) => ({ ...current, [key]: value }))}
            onDeliveryTypeChange={(value) => setHeader((current) => ({ ...current, deliveryType: value }))}
            onSaveHeader={saveHeader}
            onOpenDay={openDay}
            onOpenDateSheet={() => { if (canEditLocalForm(form)) setDateSheetOpen(true); }}
            onDeleteSession={() => { if (isCurrentForm(form)) setDeleteConfirmation(form); }}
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
            onOpenSubmitModal={() => { if (isCurrentForm(form)) setSubmitConfirmation(form); }}
            onEditSection={navigateDayPage}
            slots={{
                submitModal: (
                    <ApprovalTwoButtonModal
                        pendingDisplay="text"
                        open={submitConfirmation !== null}
                        onOpenChange={(open) => { if (!open) setSubmitConfirmation(null); }}
                        data-component="mobile_service-record_submit-modal"
                        title="제출하시겠어요?"
                        description={`확인하면 ${dayRecordLabel}이 ${editing ? "수정 제출" : "제출"}됩니다. 제출하시겠어요?`}
                        isDescriptionVisuallyHidden={false}
                        cancelLabel="취소"
                        approvalLabel="확인"
                        pendingLabel="제출 중…"
                        isPending={busy}
                        onApprove={() => submitDay(submitConfirmation)}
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
                        open={deleteConfirmation !== null}
                        onOpenChange={(open) => { if (!open && !busy) setDeleteConfirmation(null); }}
                        title={deleteQuestion}
                        description={`기록과 고객 서명이 모두 삭제됩니다. ${deleteQuestion}`}
                        isDescriptionVisuallyHidden={false}
                        cancelLabel="취소"
                        approvalLabel="삭제"
                        approvalVariant="destructive"
                        isPending={busy}
                        onApprove={() => deleteSession(deleteConfirmation)}
                    />
                ),
                errorNotification: (
                    <NotificationOneButtonModal
                        open={errorNotificationMessage !== null}
                        onOpenChange={(open) => {
                            if (!open) setErrorNotificationMessage(null);
                        }}
                        data-component="mobile_service-record_error-notification"
                        title="요청을 완료하지 못했습니다."
                        description={errorNotificationMessage ?? ""}
                        isDescriptionVisuallyHidden={false}
                        onAcknowledge={() => setErrorNotificationMessage(null)}
                    />
                ),
            }}
        />
        {recoveryForm && (
            <ApprovalTwoButtonModal
                open
                onOpenChange={(open) => { if (!open) setRecoveryForm(null); }}
                data-component="mobile_service-record_draft-recovery"
                title="이어서 작성할까요?"
                description="저장하지 않은 내용이 이 탭에 남아 있어요. 불러온 내용을 검토한 뒤 다시 제출할 수 있어요."
                isDescriptionVisuallyHidden={false}
                approvalLabel="이어서 작성"
                onApprove={() => restoreDraft(recoveryForm)}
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

function initializeDraft(
    day: number,
    context: TokenServiceRecordContext,
    storedDraft?: Pick<StoredSessionDraft, "draft">,
): Record<string, unknown> {
    const { sessions, termination } = context;
    const session = sessions.find((row) => row.sessionIndex === day);
    const serverDraft: Record<string, unknown> = {
        _date: "",
        ...(!session?.locked ? DEFAULT_DAILY_ANSWERS : {}),
        etcService: "",
        notes: "",
        paymentConfirmed: false,
        ...(session
            ? {
                _date: session.serviceDate.slice(0, 10),
                ...(session.answers ?? {}),
                etcService: session.etcService ?? "",
                notes: session.notes ?? "",
                paymentConfirmed: Boolean(session.paymentConfirmed),
            }
            : {}),
    };
    if (!storedDraft) return serverDraft;
    const restoredDraft = { ...serverDraft, ...storedDraft.draft };
    if (termination && typeof restoredDraft._date === "string" && restoredDraft._date > termination.day) {
        restoredDraft._date = "";
    }
    return restoredDraft;
}
