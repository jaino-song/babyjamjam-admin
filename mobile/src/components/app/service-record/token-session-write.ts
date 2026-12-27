import type { ServiceRecordContext, ServiceRecordSession } from "@babyjamjam/service-record-ui";
import type { ServiceDayPolicy } from "@/lib/date/business-days";
import { sessionInsertionHeaders } from "@/lib/service-records/insertion-marker";

export type InsertionMarker = string | null;
export type TokenSession = ServiceRecordSession & {
    id?: string;
    serviceRecordCaseId?: string | null;
    rowVersion?: string;
};
export type TokenServiceRecordContext = Omit<ServiceRecordContext, "sessions"> & {
    sessions: TokenSession[];
    serviceDays?: ServiceDayPolicy;
    insertionMarker?: InsertionMarker;
    sessionWriteVersion?: 1;
    emptyRowVersions?: Record<string, string>;
    selection?: { caseId: string; draftKey: string };
};

export function markerOf(context: TokenServiceRecordContext): InsertionMarker {
    return context.insertionMarker ?? null;
}

export function recordIdentity(row?: TokenSession): string | null {
    return row?.id && row.serviceRecordCaseId ? `${row.serviceRecordCaseId}:${row.id}` : null;
}

export type SessionTarget = {
    day: number;
    marker: InsertionMarker;
    linkCase: string;
    draftScope?: string;
    caseId: string | null;
    rowId: string | null;
    occupied: boolean;
    versioned: boolean;
    rowVersion?: string;
};

export function sessionTarget(context: TokenServiceRecordContext, day: number): SessionTarget {
    const session = context.sessions.find((row) => row.sessionIndex === day);
    const versioned = context.sessionWriteVersion === 1;
    const version = session ? session.rowVersion : context.emptyRowVersions?.[day];
    return {
        day,
        marker: markerOf(context),
        linkCase: JSON.stringify([context.client?.id, context.babyId]),
        draftScope: context.selection?.draftKey,
        caseId: context.selection?.caseId ?? session?.serviceRecordCaseId ?? context.sessions.find((row) => row.serviceRecordCaseId)?.serviceRecordCaseId ?? null,
        rowId: recordIdentity(session),
        occupied: Boolean(session),
        versioned,
        rowVersion: versioned && typeof version === "string" && /^[a-f0-9]{64}$/.test(version) ? version : undefined,
    };
}

export function sameCase(a: SessionTarget, b: SessionTarget): boolean {
    return a.draftScope === b.draftScope && a.linkCase === b.linkCase && (!a.caseId || !b.caseId || a.caseId === b.caseId);
}

export function sameSlot(a: SessionTarget, b: SessionTarget): boolean {
    return a.day === b.day && a.marker === b.marker && sameCase(a, b);
}

export function sameRow(a: SessionTarget, b: SessionTarget): boolean {
    return sameSlot(a, b) && a.occupied === b.occupied && a.rowId === b.rowId
        && (!a.occupied || Boolean(a.rowId) || (!a.versioned && !b.versioned));
}

export function sameVersion(a: SessionTarget, b: SessionTarget): boolean {
    return sameRow(a, b) && a.versioned === b.versioned && a.rowVersion === b.rowVersion;
}

// Only signed draft recovery can follow a persisted record to a different slot.
export function sameSignedDraftRecord(a: SessionTarget, b: SessionTarget): boolean {
    return a.occupied && b.occupied && sameCase(a, b)
        && Boolean(a.caseId && a.rowId) && a.caseId === b.caseId && a.rowId === b.rowId;
}

export function writeHeaders(target: SessionTarget): Record<string, string> | null {
    const headers = sessionInsertionHeaders(target.marker);
    if (!target.versioned) return headers;
    if (!target.rowVersion || (target.occupied && !target.rowId)) return null;
    return { ...headers, "x-service-record-row-version": target.rowVersion };
}

type Draft = Record<string, unknown>;

export function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object"
        || Array.isArray(a) !== Array.isArray(b)) return false;
    const left = a as Draft;
    const right = b as Draft;
    return Object.keys(left).length === Object.keys(right).length
        && Object.keys(left).every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
}

export function changedDraftFields(draft: Draft, baseline: Draft): Draft {
    return Object.fromEntries(Object.entries(draft).filter(([key, value]) => !sameValue(value, baseline[key])));
}

export function hasDraftConflict(changes: Draft, baseline: Draft, fresh: Draft): boolean {
    return Object.entries(changes).some(([key, value]) =>
        !sameValue(baseline[key], fresh[key]) && !sameValue(value, fresh[key]));
}

export type SubmissionBody = {
    serviceDate: string;
    answers: Draft;
    etcService?: string;
    notes?: string;
    paymentConfirmed: boolean;
    momApproval: string;
    clientSignature?: string;
};

function recordAnswers(answers: Draft): Draft {
    // The server persists these three values in their own columns.
    return Object.fromEntries(Object.entries(answers).filter(([key]) =>
        key !== "etcService" && key !== "notes" && key !== "paymentConfirmed"));
}

export function matchesSavedSubmission(
    original: SessionTarget, session: TokenSession | undefined, context: TokenServiceRecordContext,
    body: SubmissionBody, originalSession?: TokenSession,
): boolean {
    const fresh = sessionTarget(context, original.day);
    if (!session?.locked || !sameSlot(original, fresh) || !fresh.rowId
        || (original.occupied && original.rowId !== fresh.rowId)) return false;
    const signature = originalSession?.clientSignature || body.clientSignature;
    const approval = originalSession?.locked ? originalSession.momApproval : body.momApproval;
    return Boolean(signature) && signature === session.clientSignature
        && session.serviceDate.slice(0, 10) === body.serviceDate
        && session.momApproval === approval
        && sameValue(recordAnswers(session.answers ?? {}), recordAnswers(body.answers))
        && (session.etcService ?? "") === (body.etcService?.trim() ?? "")
        && (session.notes ?? "") === (body.notes?.trim() ?? "")
        && Boolean(session.paymentConfirmed) === body.paymentConfirmed;
}

/** Abort the underlying fetch and also settle when a fetch or body ignores abort. */
export async function requestWithDeadline<T>(
    ms: number, request: (signal: AbortSignal, timeoutReason: () => DOMException | undefined) => Promise<T>,
): Promise<T> {
    const controller = new AbortController();
    let reason: DOMException | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reason = new DOMException("The operation timed out.", "TimeoutError");
            reject(reason);
            controller.abort(reason);
        }, ms);
    });
    try {
        return await Promise.race([request(controller.signal, () => reason), deadline]);
    } finally {
        clearTimeout(timer);
    }
}
