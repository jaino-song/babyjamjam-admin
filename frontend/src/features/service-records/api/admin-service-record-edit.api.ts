import { withServiceRecordCase } from "../utils/case-selection";
import type {
    ServiceRecordEditConfirmResponse,
    ServiceRecordEditConfirmSiblingResult,
    ServiceRecordEditContractStage,
    ServiceRecordEditHouseholdRecordRef,
    ServiceRecordEditPreviewAssignmentPeriod,
    ServiceRecordEditPreviewHousehold,
    ServiceRecordEditPreviewHouseholdSession,
    ServiceRecordEditPreviewPeriod,
    ServiceRecordEditSchedule,
} from "@babyjamjam/shared/types/service-record";

import {
    AdminServiceRecordEditApiError,
    type AdminServiceRecordEditChanges,
    type AdminServiceRecordEditDateMove,
    type AdminServiceRecordEditDraft,
    type AdminServiceRecordEditState,
    type ServiceRecordEditDocumentChunk,
    type ServiceRecordEditDocumentScope,
    type ServiceRecordEditPreviewImpactedAssignment,
    type ServiceRecordEditPreviewResponse,
    type ServiceRecordPlannedSession,
    type ServiceRecordEditSignatureMetadata,
    type ServiceRecordEditSignatureSessionMetadata,
} from "../types";

export const SERVICE_RECORD_HOUSEHOLD_HEADER = "X-Service-Record-Household";
export const SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE = "supported";

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
    return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidDateOnly(value: unknown): value is string {
    if (typeof value !== "string") return false;
    const match = ISO_DATE_PATTERN.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year
        && parsed.getUTCMonth() === month - 1
        && parsed.getUTCDate() === day;
}

function positiveInteger(value: unknown): number | null {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function nonNegativeInteger(value: unknown): number | null {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const CONFIRM_DOCUMENT_STATUSES = [
    "not_required",
    "waiting_for_completion",
    "capability_unverified",
    "pending",
] as const;

const CONFIRM_STATUSES = ["confirmed", "no_changes"] as const;

function normalizeConfirmSiblings(value: unknown, editedCaseId: string): ServiceRecordEditConfirmSiblingResult[] | undefined {
    if (!Array.isArray(value) || value.length === 0) return undefined;
    const siblings: ServiceRecordEditConfirmSiblingResult[] = [];
    const seen = new Set([editedCaseId]);
    for (const entry of value) {
        if (!isRecord(entry) || typeof entry.caseId !== "string" || entry.caseId.length === 0 || seen.has(entry.caseId)) return undefined;
        const { caseId, revisionId, documentStatus } = entry;
        const caseVersion = nonNegativeInteger(entry.caseVersion);
        const revisionNumber = positiveInteger(entry.revisionNumber);
        if (caseVersion === null
            || (revisionId !== null && (typeof revisionId !== "string" || revisionId.length === 0))
            || (entry.revisionNumber !== null && revisionNumber === null)
            || !CONFIRM_DOCUMENT_STATUSES.includes(documentStatus as (typeof CONFIRM_DOCUMENT_STATUSES)[number])) return undefined;
        seen.add(caseId);
        siblings.push({
            caseId,
            caseVersion,
            revisionId,
            revisionNumber,
            documentStatus: documentStatus as ServiceRecordEditConfirmSiblingResult["documentStatus"],
        });
    }
    return siblings;
}

export function normalizeAdminServiceRecordEditConfirm(value: unknown): ServiceRecordEditConfirmResponse {
    const clientId = isRecord(value) ? positiveInteger(value.clientId) : null;
    const draftVersion = isRecord(value) ? positiveInteger(value.draftVersion) : null;
    const caseVersion = isRecord(value) ? nonNegativeInteger(value.caseVersion) : null;
    const revisionNumber = isRecord(value) && value.revisionNumber !== null
        ? positiveInteger(value.revisionNumber)
        : null;
    if (!isRecord(value)
        || !CONFIRM_STATUSES.includes(value.status as (typeof CONFIRM_STATUSES)[number])
        || typeof value.caseId !== "string"
        || value.caseId.length === 0
        || clientId === null
        || typeof value.draftId !== "string"
        || value.draftId.length === 0
        || draftVersion === null
        || caseVersion === null
        || (value.revisionId !== null && typeof value.revisionId !== "string")
        || (value.revisionId !== null && value.revisionId.length === 0)
        || (value.revisionNumber !== null && revisionNumber === null)
        || !CONFIRM_DOCUMENT_STATUSES.includes(value.documentStatus as (typeof CONFIRM_DOCUMENT_STATUSES)[number])
        || typeof value.confirmedAt !== "string"
        || Number.isNaN(Date.parse(value.confirmedAt))) {
        throw new Error("Invalid service record confirm response");
    }
    const siblings = normalizeConfirmSiblings(value.siblings, value.caseId);
    return {
        status: value.status as ServiceRecordEditConfirmResponse["status"],
        caseId: value.caseId,
        clientId,
        draftId: value.draftId,
        draftVersion,
        caseVersion,
        revisionId: value.revisionId,
        revisionNumber,
        documentStatus: value.documentStatus as ServiceRecordEditConfirmResponse["documentStatus"],
        confirmedAt: value.confirmedAt,
        ...(siblings ? { siblings } : {}),
    };
}

const SERVICE_RECORD_EDIT_CONTRACT_STAGES = ["completed", "rejected", "in_progress", "unknown"] as const;
type KnownServiceRecordEditContractStage = Exclude<ServiceRecordEditContractStage, null>;

function normalizeContractStage(value: unknown): { value: ServiceRecordEditContractStage; valid: boolean } {
    if (value === null) return { value: null, valid: true };
    if (typeof value !== "string") return { value: null, valid: false };
    return SERVICE_RECORD_EDIT_CONTRACT_STAGES.includes(value as KnownServiceRecordEditContractStage)
        ? { value: value as KnownServiceRecordEditContractStage, valid: true }
        : { value: null, valid: false };
}

function normalizeDraft(value: unknown): AdminServiceRecordEditDraft | null {
    if (!isRecord(value) || typeof value.id !== "string") return null;
    const changes = isRecord(value.changes) ? value.changes : {};
    const status = value.status === "DISCARDED"
        ? "DISCARDED"
        : value.status === "CONFIRMED"
            ? "CONFIRMED"
            : "ACTIVE";
    return {
        id: value.id,
        branchId: asString(value.branchId),
        serviceRecordCaseId: asString(value.serviceRecordCaseId),
        sourceCaseVersion: asNumber(value.sourceCaseVersion),
        sourceFingerprint: asString(value.sourceFingerprint),
        sourceSnapshot: value.sourceSnapshot,
        changes: changes as AdminServiceRecordEditChanges,
        draftVersion: asNumber(value.draftVersion),
        status,
        createdByUserId: asString(value.createdByUserId),
        updatedByUserId: asString(value.updatedByUserId),
        discardedByUserId: typeof value.discardedByUserId === "string" ? value.discardedByUserId : null,
        createdAt: asString(value.createdAt),
        updatedAt: asString(value.updatedAt),
        discardedAt: typeof value.discardedAt === "string" ? value.discardedAt : null,
    };
}

function normalizePreviewSession(value: unknown): ServiceRecordPlannedSession | null {
    if (!isRecord(value)) return null;
    const sessionIndex = positiveInteger(value.sessionIndex);
    const scheduleId = positiveInteger(value.scheduleId);
    const employeeId = positiveInteger(value.employeeId);
    const serviceDate = asString(value.serviceDate);
    const originalDate = asString(value.originalDate);
    const assignmentId = asString(value.assignmentId);
    const provenanceVersion = asString(value.provenanceVersion);
    if (
        sessionIndex === null
        || scheduleId === null
        || employeeId === null
        || !isValidDateOnly(serviceDate)
        || !isValidDateOnly(originalDate)
        || !assignmentId
        || !provenanceVersion
    ) return null;
    return {
        sessionIndex,
        serviceDate,
        originalDate,
        assignmentId,
        scheduleId,
        employeeId,
        provenanceVersion,
    };
}

interface NormalizedPreviewVector {
    vector: ServiceRecordEditPreviewResponse["before"];
    valid: boolean;
    hasEntries: boolean;
    hadRawEntries: boolean;
    shapeValid: boolean;
}

function normalizePreviewVectorStrict(value: unknown, expectedCount: number | null): NormalizedPreviewVector {
    if (!isRecord(value) || !Array.isArray(value.sessions)) {
        return {
            vector: { startDate: null, endDate: null, sessions: [] },
            valid: false,
            hasEntries: false,
            hadRawEntries: false,
            shapeValid: false,
        };
    }

    let valid = true;
    let shapeValid = true;
    const startDate = value.startDate === null || value.startDate === undefined
        ? null
        : isValidDateOnly(value.startDate) ? value.startDate : null;
    const endDate = value.endDate === null || value.endDate === undefined
        ? null
        : isValidDateOnly(value.endDate) ? value.endDate : null;
    if ((value.startDate !== null && value.startDate !== undefined && startDate === null)
        || (value.endDate !== null && value.endDate !== undefined && endDate === null)) {
        valid = false;
        shapeValid = false;
    }
    if (startDate && endDate && startDate > endDate) {
        valid = false;
        shapeValid = false;
    }

    const seenIndexes = new Set<number>();
    const seenServiceDates = new Set<string>();
    const sessions: ServiceRecordPlannedSession[] = [];
    for (const rawSession of value.sessions) {
        const normalized = normalizePreviewSession(rawSession);
        if (!normalized || seenIndexes.has(normalized.sessionIndex)) {
            valid = false;
            shapeValid = false;
            continue;
        }
        if (seenServiceDates.has(normalized.serviceDate)) {
            valid = false;
            shapeValid = false;
            continue;
        }
        seenIndexes.add(normalized.sessionIndex);
        seenServiceDates.add(normalized.serviceDate);
        sessions.push(normalized);
    }
    sessions.sort((left, right) => left.sessionIndex - right.sessionIndex);
    if (expectedCount !== null) {
        if (sessions.length !== expectedCount
            || sessions.some((session, index) => session.sessionIndex !== index + 1)) {
            valid = false;
        }
    }
    if (sessions.length > 0 && (!startDate || !endDate)) valid = false;
    if (startDate && endDate) {
        for (const session of sessions) {
            if (session.serviceDate < startDate || session.serviceDate > endDate) {
                valid = false;
            }
        }
    }
    return {
        vector: { startDate, endDate, sessions },
        valid,
        hasEntries: sessions.length > 0,
        hadRawEntries: value.sessions.length > 0,
        shapeValid,
    };
}

interface NormalizedPreviewProvenance {
    items: ServiceRecordEditPreviewResponse["provenance"];
    valid: boolean;
}

function normalizePreviewProvenance(value: unknown): NormalizedPreviewProvenance {
    if (!Array.isArray(value)) return { items: [], valid: false };
    let valid = true;
    const items: ServiceRecordEditPreviewResponse["provenance"] = [];
    const seen = new Set<string>();
    for (const rawItem of value) {
        if (!isRecord(rawItem)) {
            valid = false;
            continue;
        }
        const assignmentId = asString(rawItem.assignmentId);
        const scheduleId = positiveInteger(rawItem.scheduleId);
        const employeeId = positiveInteger(rawItem.employeeId);
        const startDate = asString(rawItem.startDate);
        const endDate = asString(rawItem.endDate);
        const provenanceVersion = asString(rawItem.provenanceVersion);
        const key = `${assignmentId}:${scheduleId ?? ""}:${employeeId ?? ""}:${provenanceVersion}`;
        if (!assignmentId || scheduleId === null || employeeId === null
            || !isValidDateOnly(startDate) || !isValidDateOnly(endDate)
            || startDate > endDate || !provenanceVersion || seen.has(key)) {
            valid = false;
            continue;
        }
        seen.add(key);
        items.push({ assignmentId, scheduleId, employeeId, startDate, endDate, provenanceVersion });
    }
    return { items, valid };
}

function hasCompleteProvenance(
    beforeSessions: ServiceRecordPlannedSession[],
    afterSessions: ServiceRecordPlannedSession[],
    provenance: ServiceRecordEditPreviewResponse["provenance"],
): boolean {
    const hasIdentity = (session: ServiceRecordPlannedSession) => provenance.some((range) => (
        range.assignmentId === session.assignmentId
        && range.scheduleId === session.scheduleId
        && range.employeeId === session.employeeId
        && range.provenanceVersion === session.provenanceVersion
    ));
    const hasAfterDateCoverage = (session: ServiceRecordPlannedSession) => provenance.some((range) => (
        range.assignmentId === session.assignmentId
        && range.scheduleId === session.scheduleId
        && range.employeeId === session.employeeId
        && range.provenanceVersion === session.provenanceVersion
        && session.serviceDate >= range.startDate
        && session.serviceDate <= range.endDate
    ));
    return [...beforeSessions, ...afterSessions].every(hasIdentity)
        && afterSessions.every(hasAfterDateCoverage);
}

const UNKNOWN_SIGNATURE_METADATA: ServiceRecordEditSignatureMetadata = {
    treatment: "manual_review",
    evidence: "unverified",
    sessions: [],
};

const UNKNOWN_DOCUMENT_SCOPE: ServiceRecordEditDocumentScope = {
    evidence: "unverified",
    serviceRecordSnapshot: {
        documentIds: [],
        snapshotVersion: null,
        chunks: [],
    },
    currentRevision: {
        id: null,
        revisionNumber: null,
        formVersion: null,
    },
    form: { version: null },
    contract: {
        currentDocumentId: null,
        stage: "unknown",
    },
};

function nullablePositiveInteger(value: unknown): { value: number | null; valid: boolean } {
    if (value === null) return { value: null, valid: true };
    const normalized = positiveInteger(value);
    return normalized === null ? { value: null, valid: false } : { value: normalized, valid: true };
}

function nullableNonNegativeInteger(value: unknown): { value: number | null; valid: boolean } {
    if (value === null) return { value: null, valid: true };
    const normalized = typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
    return normalized === null ? { value: null, valid: false } : { value: normalized, valid: true };
}

function nullableIsoTimestamp(value: unknown): { value: string | null; valid: boolean } {
    if (value === null) return { value: null, valid: true };
    if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return { value: null, valid: false };
    return { value, valid: true };
}

interface NormalizedSignatureMetadata {
    metadata: ServiceRecordEditSignatureMetadata;
    valid: boolean;
}

function normalizeSignatureSessions(value: unknown[]) {
    let valid = true;
    const sessions: ServiceRecordEditSignatureSessionMetadata[] = [];
    const seen = new Set<number>();
    for (const rawSession of value) {
        if (!isRecord(rawSession)) {
            valid = false;
            continue;
        }
        const sessionIndex = positiveInteger(rawSession.sessionIndex);
        const signedAt = nullableIsoTimestamp(rawSession.signedAt);
        const submittedAt = nullableIsoTimestamp(rawSession.submittedAt);
        if (sessionIndex === null
            || typeof rawSession.hasSignature !== "boolean"
            || !signedAt.valid
            || !submittedAt.valid
            || seen.has(sessionIndex)) {
            valid = false;
            continue;
        }
        seen.add(sessionIndex);
        sessions.push({
            sessionIndex,
            hasSignature: rawSession.hasSignature,
            signedAt: signedAt.value,
            submittedAt: submittedAt.value,
        });
    }
    sessions.sort((left, right) => left.sessionIndex - right.sessionIndex);
    return { sessions, valid };
}

function normalizeSignatureMetadata(value: unknown): NormalizedSignatureMetadata {
    if (!isRecord(value)
        || (value.treatment !== "preserve_existing" && value.treatment !== "manual_review")
        || (value.evidence !== "observed" && value.evidence !== "unverified")
        || !Array.isArray(value.sessions)) {
        return { metadata: UNKNOWN_SIGNATURE_METADATA, valid: false };
    }
    const { sessions, valid } = normalizeSignatureSessions(value.sessions);
    return {
        metadata: {
            treatment: value.treatment,
            evidence: value.evidence,
            sessions,
        },
        valid,
    };
}

interface NormalizedDocumentScope {
    scope: ServiceRecordEditDocumentScope;
    valid: boolean;
}

function normalizeDocumentScope(value: unknown): NormalizedDocumentScope {
    if (!isRecord(value)
        || (value.evidence !== "observed" && value.evidence !== "unverified")
        || !isRecord(value.serviceRecordSnapshot)
        || !isRecord(value.currentRevision)
        || !isRecord(value.form)
        || !isRecord(value.contract)
        || !Array.isArray(value.serviceRecordSnapshot.documentIds)
        || !Array.isArray(value.serviceRecordSnapshot.chunks)) {
        return { scope: UNKNOWN_DOCUMENT_SCOPE, valid: false };
    }
    let valid = true;
    const documentIds = value.serviceRecordSnapshot.documentIds.filter((id): id is string => {
        const validId = typeof id === "string" && id.length > 0;
        if (!validId) valid = false;
        return validId;
    });
    const snapshotVersion = nullablePositiveInteger(value.serviceRecordSnapshot.snapshotVersion);
    if (!snapshotVersion.valid) valid = false;
    const chunks: ServiceRecordEditDocumentChunk[] = [];
    const seenChunks = new Set<string>();
    for (const rawChunk of value.serviceRecordSnapshot.chunks) {
        if (!isRecord(rawChunk)) {
            valid = false;
            continue;
        }
        const documentId = asString(rawChunk.documentId);
        const chunkSnapshotVersion = nullablePositiveInteger(rawChunk.snapshotVersion);
        const snapshotChunkIndex = nullableNonNegativeInteger(rawChunk.snapshotChunkIndex);
        const key = `${documentId}:${chunkSnapshotVersion.value ?? ""}:${snapshotChunkIndex.value ?? ""}`;
        if (!documentId || !chunkSnapshotVersion.valid || !snapshotChunkIndex.valid || seenChunks.has(key)) {
            valid = false;
            continue;
        }
        seenChunks.add(key);
        chunks.push({
            documentId,
            snapshotVersion: chunkSnapshotVersion.value,
            snapshotChunkIndex: snapshotChunkIndex.value,
        });
    }
    const revisionId = value.currentRevision.id === null ? null : asString(value.currentRevision.id);
    const revisionNumber = nullablePositiveInteger(value.currentRevision.revisionNumber);
    const revisionFormVersion = nullablePositiveInteger(value.currentRevision.formVersion);
    const formVersion = nullablePositiveInteger(value.form.version);
    const currentDocumentId = value.contract.currentDocumentId === null ? null : asString(value.contract.currentDocumentId);
    const stageResult = normalizeContractStage(value.contract.stage);
    if ((value.currentRevision.id !== null && !revisionId)
        || !revisionNumber.valid
        || !revisionFormVersion.valid
        || !formVersion.valid
        || (value.contract.currentDocumentId !== null && !currentDocumentId)
        || !stageResult.valid) {
        valid = false;
    }
    return {
        scope: {
            evidence: value.evidence,
            serviceRecordSnapshot: { documentIds, snapshotVersion: snapshotVersion.value, chunks },
            currentRevision: { id: revisionId, revisionNumber: revisionNumber.value, formVersion: revisionFormVersion.value },
            form: { version: formVersion.value },
            contract: { currentDocumentId, stage: stageResult.value },
        },
        valid,
    };
}

function stripServiceDateSnapshots(changes: AdminServiceRecordEditChanges): AdminServiceRecordEditChanges {
    return {
        ...(changes.header ? { header: { ...changes.header } } : {}),
        ...(changes.sessions
            ? {
                sessions: changes.sessions.map((session) => ({
                    sessionIndex: session.sessionIndex,
                    ...(session.answers ? { answers: { ...session.answers } } : {}),
                    ...(session.etcService !== undefined ? { etcService: session.etcService } : {}),
                    ...(session.notes !== undefined ? { notes: session.notes } : {}),
                    ...(session.paymentConfirmed !== undefined ? { paymentConfirmed: session.paymentConfirmed } : {}),
                })),
            }
            : {}),
    };
}

function normalizeImpactedAssignmentDetails(value: unknown[]): ServiceRecordEditPreviewImpactedAssignment[] {
    const details: ServiceRecordEditPreviewImpactedAssignment[] = [];
    for (const item of value) {
        if (!isRecord(item) || typeof item.assignmentId !== "string" || item.assignmentId === "") continue;
        details.push({
            assignmentId: item.assignmentId,
            employeeName: typeof item.employeeName === "string" && item.employeeName.trim() !== "" ? item.employeeName : null,
            startDate: typeof item.startDate === "string" ? item.startDate : null,
            endDate: typeof item.endDate === "string" ? item.endDate : null,
        });
    }
    return details;
}

function normalizeRequiredPeriod(value: unknown): ServiceRecordEditPreviewPeriod["after"] | null {
    if (!isRecord(value) || !isValidDateOnly(value.startDate) || !isValidDateOnly(value.endDate)) return null;
    return { startDate: value.startDate, endDate: value.endDate };
}

function normalizePreviewPeriod(value: unknown): ServiceRecordEditPreviewPeriod | null {
    if (!isRecord(value) || !isRecord(value.before)) return null;
    const { startDate, endDate } = value.before;
    if ((startDate !== null && !isValidDateOnly(startDate)) || (endDate !== null && !isValidDateOnly(endDate))) return null;
    const after = normalizeRequiredPeriod(value.after);
    return after ? { before: { startDate, endDate }, after } : null;
}

function normalizeAssignmentPeriods(value: unknown[]): ServiceRecordEditPreviewAssignmentPeriod[] {
    const periods: ServiceRecordEditPreviewAssignmentPeriod[] = [];
    for (const item of value) {
        if (!isRecord(item) || typeof item.assignmentId !== "string" || item.assignmentId === ""
            || (item.employeeName !== null && typeof item.employeeName !== "string")) continue;
        const before = normalizeRequiredPeriod(item.before);
        const after = normalizeRequiredPeriod(item.after);
        if (before && after) {
            periods.push({ assignmentId: item.assignmentId, employeeName: item.employeeName, before, after });
        }
    }
    return periods;
}

function normalizeHouseholdRecordRef(value: unknown): ServiceRecordEditHouseholdRecordRef | null {
    if (!isRecord(value) || typeof value.caseId !== "string" || value.caseId === ""
        || (typeof value.babyName !== "string" && value.babyName !== null)) return null;
    return { caseId: value.caseId, babyName: value.babyName };
}

function normalizePreviewHouseholdSessions(value: unknown): ServiceRecordEditPreviewHouseholdSession[] | null {
    if (!Array.isArray(value)) return null;
    const sessions: ServiceRecordEditPreviewHouseholdSession[] = [];
    const seen = new Set<number>();
    for (const entry of value) {
        if (!isRecord(entry)) return null;
        const sessionIndex = positiveInteger(entry.sessionIndex);
        const { before, after } = entry;
        if (sessionIndex === null || seen.has(sessionIndex)
            || !isValidDateOnly(before) || !isValidDateOnly(after) || before === after) return null;
        seen.add(sessionIndex);
        sessions.push({ sessionIndex, before, after });
    }
    return sessions.sort((left, right) => left.sessionIndex - right.sessionIndex);
}

function normalizePreviewHousehold(value: unknown): ServiceRecordEditPreviewHousehold | null {
    if (!isRecord(value) || !Array.isArray(value.schedules) || !Array.isArray(value.records)) return null;
    const client = normalizePreviewPeriod(value.client);
    if (!client) return null;

    const schedules: ServiceRecordEditPreviewHousehold["schedules"] = [];
    for (const schedule of value.schedules) {
        if (!isRecord(schedule) || (typeof schedule.employeeName !== "string" && schedule.employeeName !== null)) return null;
        const scheduleId = positiveInteger(schedule.scheduleId);
        const before = normalizeRequiredPeriod(schedule.before);
        const after = normalizeRequiredPeriod(schedule.after);
        if (scheduleId === null || !before || !after) return null;
        schedules.push({ scheduleId, employeeName: schedule.employeeName, before, after });
    }

    const records: ServiceRecordEditPreviewHousehold["records"] = [];
    for (const entry of value.records) {
        if (!isRecord(entry) || typeof entry.edited !== "boolean" || typeof entry.fingerprint !== "string"
            || entry.fingerprint === "" || !Array.isArray(entry.assignmentPeriods) || typeof entry.storesPlan !== "boolean") return null;
        const record = normalizeHouseholdRecordRef(entry.record);
        const period = normalizePreviewPeriod(entry.period);
        const assignmentPeriods = normalizeAssignmentPeriods(entry.assignmentPeriods);
        if (!record || !period || assignmentPeriods.length !== entry.assignmentPeriods.length) return null;
        const hasSessions = Object.hasOwn(entry, "sessions");
        const hasSignedSessions = Object.hasOwn(entry, "signedSessions");
        if (entry.edited && (hasSessions || hasSignedSessions)) return null;
        if (hasSignedSessions && !hasSessions) return null;

        const sessions = hasSessions ? normalizePreviewHouseholdSessions(entry.sessions) : [];
        if (!sessions) return null;
        let signedSessions: ServiceRecordEditSignatureSessionMetadata[] = [];
        if (hasSignedSessions) {
            if (!Array.isArray(entry.signedSessions)) return null;
            const signatures = normalizeSignatureSessions(entry.signedSessions);
            const sessionIndexes = new Set(sessions.map(({ sessionIndex }) => sessionIndex));
            if (!signatures.valid || signatures.sessions.some(({ sessionIndex }) => !sessionIndexes.has(sessionIndex))) return null;
            signedSessions = signatures.sessions;
        }
        records.push({
            record,
            edited: entry.edited,
            fingerprint: entry.fingerprint,
            period,
            assignmentPeriods,
            storesPlan: entry.storesPlan,
            ...(sessions.length > 0 ? { sessions } : {}),
            ...(signedSessions.length > 0 ? { signedSessions } : {}),
        });
    }

    return records.filter(({ edited }) => edited).length === 1 ? { client, schedules, records } : null;
}

export function normalizeAdminServiceRecordEditPreview(value: unknown): ServiceRecordEditPreviewResponse {
    const payload = isRecord(value) ? value : {};
    const blockingReasonsPresent = Array.isArray(payload.blockingReasons);
    const rawReasons: unknown[] = Array.isArray(payload.blockingReasons) ? payload.blockingReasons : [];
    const malformedBlockingReason = !blockingReasonsPresent
        || rawReasons.some((reason) => !isRecord(reason) || !asString(reason.code) || !asString(reason.message));
    const blockingReasons = rawReasons.flatMap((reason): ServiceRecordEditPreviewResponse["blockingReasons"] => {
        if (!isRecord(reason)) return [];
        const code = asString(reason.code);
        const message = asString(reason.message);
        if (!code || !message) return [];
        const record = normalizeHouseholdRecordRef(reason.record);
        return [{
            code,
            message,
            ...(typeof reason.sessionIndex === "number" ? { sessionIndex: reason.sessionIndex } : {}),
            ...(typeof reason.assignmentId === "string" ? { assignmentId: reason.assignmentId } : {}),
            ...(record ? { record } : {}),
        }];
    });
    const contentChanges = isRecord(payload.contentChanges) ? payload.contentChanges : {};
    const requiredSessionCount = payload.requiredSessionCount === null
        ? null
        : positiveInteger(payload.requiredSessionCount);
    const beforeResult = normalizePreviewVectorStrict(payload.before, requiredSessionCount);
    const afterResult = normalizePreviewVectorStrict(payload.after, requiredSessionCount);
    const provenanceResult = normalizePreviewProvenance(payload.provenance);
    const signatureResult = normalizeSignatureMetadata(payload.signatureMetadata);
    const documentResult = normalizeDocumentScope(payload.documentScope);
    const period = normalizePreviewPeriod(payload.period);
    const household = normalizePreviewHousehold(payload.household);
    const draftVersion = positiveInteger(payload.draftVersion);
    const sourceCaseVersion = nonNegativeInteger(payload.sourceCaseVersion);
    const sourceFingerprint = typeof payload.sourceFingerprint === "string" && payload.sourceFingerprint.length > 0;
    const calendarVersion = typeof payload.calendarVersion === "string" && payload.calendarVersion.length > 0;
    const hasPreviewEnvelope = isRecord(value)
        && typeof payload.previewId === "string"
        && payload.previewId.length > 0
        && typeof payload.draftId === "string"
        && payload.draftId.length > 0
        && isRecord(payload.before)
        && isRecord(payload.after)
        && draftVersion !== null
        && sourceCaseVersion !== null
        && (payload.requiredSessionCount === null || requiredSessionCount !== null)
        && sourceFingerprint
        && calendarVersion;
    const hasLegitimateBlockingProjection = blockingReasons.length > 0
        && beforeResult.hadRawEntries === false
        && afterResult.hadRawEntries === false
        && beforeResult.shapeValid
        && afterResult.shapeValid
        && provenanceResult.items.length === 0
        && hasPreviewEnvelope;
    const vectorCoverageInvalid = requiredSessionCount === null
        || !beforeResult.valid
        || !afterResult.valid
        || !hasCompleteProvenance(
            beforeResult.vector.sessions,
            afterResult.vector.sessions,
            provenanceResult.items,
        );
    const envelopeOrMetadataInvalid = malformedBlockingReason
        || !hasPreviewEnvelope
        || !provenanceResult.valid
        || !signatureResult.valid
        || !documentResult.valid
        || (payload.household !== undefined && household === null);
    const invalidPreview = envelopeOrMetadataInvalid
        || (!hasLegitimateBlockingProjection && vectorCoverageInvalid);
    const normalizedReasons = [
        ...blockingReasons,
        ...(invalidPreview
            ? [{ code: "INVALID_PREVIEW_RESPONSE", message: "미리보기 응답을 확인할 수 없습니다." }]
            : []),
    ];
    return {
        previewId: asString(payload.previewId),
        draftId: asString(payload.draftId),
        draftVersion: asNumber(payload.draftVersion),
        sourceCaseVersion: asNumber(payload.sourceCaseVersion),
        sourceFingerprint: asString(payload.sourceFingerprint),
        requiredSessionCount,
        calendarVersion: asString(payload.calendarVersion),
        before: beforeResult.vector,
        after: afterResult.vector,
        provenance: provenanceResult.items,
        contentChanges: {
            headerChanged: contentChanges.headerChanged === true,
            changedSessionIndexes: Array.isArray(contentChanges.changedSessionIndexes)
                ? contentChanges.changedSessionIndexes.filter((index): index is number => typeof index === "number" && Number.isInteger(index))
                : [],
        },
        impactedAssignments: Array.isArray(payload.impactedAssignments)
            ? payload.impactedAssignments.filter((assignmentId): assignmentId is string => typeof assignmentId === "string")
            : [],
        ...(Array.isArray(payload.impactedAssignmentDetails)
            ? { impactedAssignmentDetails: normalizeImpactedAssignmentDetails(payload.impactedAssignmentDetails) }
            : {}),
        ...(period ? { period } : {}),
        ...(Array.isArray(payload.assignmentPeriods)
            ? { assignmentPeriods: normalizeAssignmentPeriods(payload.assignmentPeriods) }
            : {}),
        ...(household ? { household } : {}),
        blockingReasons: normalizedReasons,
        signatureMetadata: signatureResult.metadata,
        documentScope: documentResult.scope,
    };
}

export function normalizeAdminServiceRecordEditState(value: unknown): AdminServiceRecordEditState {
    const payload = isRecord(value) ? value : {};
    return {
        draft: normalizeDraft(payload.draft),
        sourceChanged: payload.sourceChanged === true,
        sourceCaseVersion: asNumber(payload.sourceCaseVersion),
        sourceFingerprint: asString(payload.sourceFingerprint),
    };
}

async function readBody(response: Response): Promise<unknown> {
    try {
        return await response.json();
    } catch {
        return null;
    }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(path, {
        cache: "no-store",
        ...init,
        headers: {
            Accept: "application/json",
            ...(init.body ? { "Content-Type": "application/json" } : {}),
            ...(init.headers ?? {}),
        },
    });
    const body = await readBody(response);
    if (!response.ok) throw new AdminServiceRecordEditApiError(response.status, body);
    return body as T;
}

function draftPath(clientId: string, caseId?: string): string {
    return withServiceRecordCase(`/api/admin/service-records/client/${encodeURIComponent(clientId)}/draft`, caseId);
}

function draftIdPath(draftId: string): string {
    return `/api/admin/service-records/drafts/${encodeURIComponent(draftId)}`;
}

export const adminServiceRecordEditApi = {
    async getDraft(clientId: string, caseId?: string): Promise<AdminServiceRecordEditState> {
        const body = await request<unknown>(draftPath(clientId, caseId), { method: "GET" });
        return normalizeAdminServiceRecordEditState(body);
    },

    async startDraft(
        clientId: string,
        changes: AdminServiceRecordEditChanges | undefined,
        caseId: string | undefined,
        expectedSourceCaseVersion: number,
    ): Promise<AdminServiceRecordEditState> {
        const body = await request<unknown>(draftPath(clientId, caseId), {
            method: "POST",
            body: JSON.stringify({ changes, expectedSourceCaseVersion }),
        });
        return normalizeAdminServiceRecordEditState(body);
    },

    async updateDraft(
        draftId: string,
        expectedDraftVersion: number,
        changes: AdminServiceRecordEditChanges,
        dateMove?: AdminServiceRecordEditDateMove,
        schedule?: ServiceRecordEditSchedule,
        dateMoves?: AdminServiceRecordEditDateMove[],
    ): Promise<AdminServiceRecordEditState> {
        // The server rejects the pair too; failing here keeps a wrong call from reaching it.
        if (dateMove && schedule) throw new Error("dateMove and schedule cannot be sent together");
        if (dateMoves && (dateMove || schedule)) throw new Error("dateMoves and dateMove or schedule cannot be sent together");
        const body = await request<unknown>(draftIdPath(draftId), {
            method: "PATCH",
            body: JSON.stringify({
                expectedDraftVersion,
                changes: stripServiceDateSnapshots(changes),
                ...(dateMove ? { dateMove } : {}),
                ...(dateMoves ? { dateMoves } : {}),
                ...(schedule ? { schedule } : {}),
            }),
        });
        return normalizeAdminServiceRecordEditState(body);
    },

    async previewDraft(
        draftId: string,
        expectedDraftVersion: number,
        options?: { householdDisplay?: boolean },
    ): Promise<ServiceRecordEditPreviewResponse> {
        const body = await request<unknown>(`${draftIdPath(draftId)}/preview`, {
            method: "POST",
            headers: options?.householdDisplay === true
                ? { [SERVICE_RECORD_HOUSEHOLD_HEADER]: SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE }
                : {},
            body: JSON.stringify({ expectedDraftVersion }),
        });
        return normalizeAdminServiceRecordEditPreview(body);
    },

    async confirmDraft(
        draftId: string,
        expectedDraftVersion: number,
        previewId: string,
        idempotencyKey: string,
        options?: { householdDisplay?: boolean },
    ): Promise<ServiceRecordEditConfirmResponse> {
        const body = await request<unknown>(`${draftIdPath(draftId)}/confirm`, {
            method: "POST",
            headers: options?.householdDisplay === true
                ? { [SERVICE_RECORD_HOUSEHOLD_HEADER]: SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE }
                : {},
            body: JSON.stringify({ expectedDraftVersion, previewId, idempotencyKey }),
        });
        return normalizeAdminServiceRecordEditConfirm(body);
    },

    async discardDraft(
        draftId: string,
        expectedDraftVersion: number,
    ): Promise<AdminServiceRecordEditState> {
        const body = await request<unknown>(`${draftIdPath(draftId)}/discard`, {
            method: "POST",
            body: JSON.stringify({ expectedDraftVersion }),
        });
        return normalizeAdminServiceRecordEditState(body);
    },
};
