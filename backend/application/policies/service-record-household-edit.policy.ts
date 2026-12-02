import { createHash } from "node:crypto";
import type {
    ServiceRecordEditHouseholdRecordRef,
    ServiceRecordEditPreviewAssignmentPeriod,
    ServiceRecordEditPreviewBlockingReason,
    ServiceRecordEditPreviewHousehold,
    ServiceRecordEditPreviewHouseholdRecord,
    ServiceRecordEditPreviewHouseholdSession,
    ServiceRecordEditPreviewPeriod,
    ServiceRecordEditSignatureSessionMetadata,
    ServiceRecordPlannedSession,
} from "@babyjamjam/shared/types/service-record";
import type { KrBusinessDayCalendar } from "@babyjamjam/shared/utils/business-days";

import { IMMUTABLE_FINALIZATION_STATUSES, SERVICE_RECORD_CASE_STATUS } from "application/services/service-record-lifecycle.service";
import { getServiceRecordFinalizationDueAt } from "domain/constants/service-record-link-message";
import { ServiceRecordEditConflictError } from "domain/errors/service-record-edit.error";
import type {
    ServiceRecordEditConfirmHouseholdAssignment,
    ServiceRecordEditConfirmHouseholdParticipant,
    ServiceRecordEditConfirmHouseholdPlan,
    ServiceRecordEditConfirmHouseholdSchedule,
    ServiceRecordEditHouseholdSnapshot,
    ServiceRecordEditJsonValue,
    ServiceRecordEditSource,
    ServiceRecordEditSourceAssignment,
} from "domain/repositories/service-record-edit.repository.interface";

import {
    assignmentWrites,
    buildServiceRecordEditPreview,
    resolveServiceRecordScheduleProjection,
    storedServiceDays,
    type ServiceRecordEditPreviewWithResume,
} from "./service-record-edit-preview.policy";
import { classifyPeriodOwnership } from "./service-record-period-ownership.policy";

export const SERVICE_RECORD_HOUSEHOLD_BLOCKING_CODES = [
    "HOUSEHOLD_SOURCE_UNAVAILABLE", "HOUSEHOLD_SIBLING_FINALIZED", "HOUSEHOLD_SESSION_COUNT_MISMATCH",
    "HOUSEHOLD_SIBLING_BLOCKED", "HOUSEHOLD_SCHEDULE_OVERLAP",
] as const;
export type ServiceRecordHouseholdBlockingCode = (typeof SERVICE_RECORD_HOUSEHOLD_BLOCKING_CODES)[number];

export interface ServiceRecordHouseholdEditInput {
    source: ServiceRecordEditSource;
    preview: Pick<ServiceRecordEditPreviewWithResume, "before" | "after" | "blockingReasons" | "warnings">;
    household: ServiceRecordEditHouseholdSnapshot | undefined;
    /** The branch calendar without a client policy: the object given to buildServiceRecordEditPreview. */
    calendar: KrBusinessDayCalendar;
}

export interface ServiceRecordHouseholdEditResult {
    preview?: ServiceRecordEditPreviewHousehold;
    plan?: ServiceRecordEditConfirmHouseholdPlan;
    blockingReasons: ServiceRecordEditPreviewBlockingReason[];
}

const BLOCKING_MESSAGES: Record<ServiceRecordHouseholdBlockingCode, string> = {
    HOUSEHOLD_SOURCE_UNAVAILABLE: "The other records of this household could not be read",
    HOUSEHOLD_SIBLING_FINALIZED: "Another record of this household is already finalized",
    HOUSEHOLD_SESSION_COUNT_MISMATCH: "Another record of this household has a different number of sessions",
    HOUSEHOLD_SIBLING_BLOCKED: "A record of this household cannot follow this change",
    HOUSEHOLD_SCHEDULE_OVERLAP: "The household period would overlap another schedule of this client",
};

type Period = ServiceRecordEditPreviewPeriod["after"];
type Vector = ServiceRecordPlannedSession[];
type ProjectedSiblingVector = Pick<ReturnType<typeof resolveServiceRecordScheduleProjection>, "entries" | "blockingReasons">;
type SiblingVector = ProjectedSiblingVector | ProjectedSiblingVector & {
    before: Vector;
    signatureSessions: ServiceRecordEditSignatureSessionMetadata[];
};

interface Participant {
    source: ServiceRecordEditSource;
    edited: boolean;
    vector: Vector;
    sessions?: ServiceRecordEditPreviewHouseholdSession[];
    signedSessions?: ServiceRecordEditSignatureSessionMetadata[];
}

interface AssignmentWrite {
    assignmentId: string;
    scheduleId: number;
    period: Period;
    stored: ServiceRecordEditSourceAssignment;
}

function compare<T extends string | number>(left: T | null, right: T | null): number {
    if (left === right) return 0;
    return left === null || (right !== null && left < right) ? -1 : 1;
}

function canonicalJson(value: ServiceRecordEditJsonValue): string {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    const properties = Object.entries(value).sort(([left], [right]) => compare(left, right));
    return `{${properties.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
}

export function serviceRecordHouseholdRecordFingerprint(source: ServiceRecordEditSource): string {
    const { caseId, caseVersion, requiredSessionCount, startDate, endDate, plannedSessions, caseLifecycle: { status } } = source;
    const statusClass = IMMUTABLE_FINALIZATION_STATUSES.has(status) ? "immutable"
        : status === SERVICE_RECORD_CASE_STATUS.MIGRATION_REVIEW_REQUIRED ? "migration_review" : "open";
    const sessions = [...source.sessions]
        .sort((left, right) => left.sessionIndex - right.sessionIndex || compare(left.id, right.id))
        .map(({ sessionIndex, serviceDate, scheduleId, employeeId, locked, submittedAt, clientSignedAt }) => ({
            sessionIndex, serviceDate, scheduleId, employeeId, locked, submitted: submittedAt !== null, signed: clientSignedAt !== null,
        }));
    const assignments = [...source.assignments]
        .sort((left, right) => compare(left.scheduleId, right.scheduleId) || compare(left.id, right.id))
        .map((row) => ({
            id: row.id, scheduleId: row.scheduleId, employeeId: row.employeeId,
            startDate: row.startDate, endDate: row.endDate, replaced: row.replaced,
            scheduleStartDate: row.scheduleStartDate, scheduleEndDate: row.scheduleEndDate,
            terminated: row.scheduleTerminatedAt !== null,
        }));
    const payload = { caseId, caseVersion, requiredSessionCount, startDate, endDate, plannedSessions, statusClass, sessions, assignments };
    return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

function movedSessionDates(before: Vector, after: Vector): ServiceRecordEditPreviewHouseholdSession[] {
    const beforeDates = new Map(before.map(({ sessionIndex, serviceDate }) => [sessionIndex, serviceDate]));
    return after.flatMap(({ sessionIndex, serviceDate }) => {
        const previousDate = beforeDates.get(sessionIndex);
        return previousDate !== undefined && previousDate !== serviceDate
            ? [{ sessionIndex, before: previousDate, after: serviceDate }]
            : [];
    }).sort((left, right) => left.sessionIndex - right.sessionIndex);
}

export function serviceRecordHouseholdMirrorChanges(
    preview: Pick<ServiceRecordEditPreviewWithResume, "before" | "after">,
): { sessions: Array<{ sessionIndex: number; serviceDate: string }> } {
    return {
        sessions: movedSessionDates(preview.before.sessions, preview.after.sessions)
            .map(({ sessionIndex, after }) => ({ sessionIndex, serviceDate: after })),
    };
}

function siblingVector(
    sibling: ServiceRecordEditSource,
    input: ServiceRecordHouseholdEditInput,
    changes: ReturnType<typeof serviceRecordHouseholdMirrorChanges>,
): SiblingVector {
    const { entries, blockingReasons } = resolveServiceRecordScheduleProjection(
        sibling, input.calendar.withServiceDays(storedServiceDays(sibling)),
    );
    if (blockingReasons.length > 0 || entries.length === 0
        || sibling.requiredSessionCount !== input.source.requiredSessionCount
        || entries.length !== input.preview.after.sessions.length) {
        return { entries, blockingReasons };
    }

    const mirror = buildServiceRecordEditPreview({
        source: sibling,
        changes,
        calendar: input.calendar,
        draftId: "household-mirror",
        previewId: "household-mirror",
        draftVersion: 0,
        sourceCaseVersion: sibling.caseVersion,
        sourceFingerprint: "",
    });
    return {
        entries: mirror.after.sessions,
        blockingReasons: mirror.blockingReasons,
        before: mirror.before.sessions,
        signatureSessions: mirror.signatureMetadata.sessions,
    };
}

function reason(
    code: ServiceRecordHouseholdBlockingCode,
    record?: ServiceRecordEditHouseholdRecordRef,
    sessionIndex?: number,
): ServiceRecordEditPreviewBlockingReason {
    return {
        code,
        message: BLOCKING_MESSAGES[code],
        ...(record ? { record } : {}),
        ...(sessionIndex !== undefined ? { sessionIndex } : {}),
    };
}

function recordRef(source: ServiceRecordEditSource): ServiceRecordEditHouseholdRecordRef {
    return { caseId: source.caseId, babyName: source.header.babyName };
}

function vectorPeriod(vector: Vector): Period {
    const first = vector[0];
    const last = vector.at(-1);
    if (!first || !last) throw new Error("A household period requires a nonempty vector");
    return { startDate: first.serviceDate, endDate: last.serviceDate };
}

function unionPeriod(left: Period, right: Period): Period {
    return {
        startDate: left.startDate < right.startDate ? left.startDate : right.startDate,
        endDate: left.endDate > right.endDate ? left.endDate : right.endDate,
    };
}

function periodsOverlap(left: Period, right: Period): boolean {
    return left.startDate <= right.endDate && right.startDate <= left.endDate;
}

function periodChanged(before: ServiceRecordEditPreviewPeriod["before"], after: Period): boolean {
    return before.startDate !== after.startDate || before.endDate !== after.endDate;
}

function schedulePeriod(row: ServiceRecordEditSourceAssignment): Period {
    return { startDate: row.scheduleStartDate, endDate: row.scheduleEndDate };
}

function participantWrites(participant: Participant, edges: Period, historicalOnly: ReadonlySet<string>): AssignmentWrite[] {
    const { source, vector } = participant;
    const storedById = new Map(source.assignments.map((row) => [row.id, row]));
    const owners = new Set(vector.map((entry) => entry.assignmentId));
    return assignmentWrites(source, edges.startDate, edges.endDate, owners, historicalOnly)
        .map(({ assignmentId, scheduleId, startDate, endDate }) => {
            const stored = storedById.get(assignmentId);
            // assignmentWrites emits only existing rows with both identifiers.
            if (!stored || assignmentId === null || scheduleId === null) throw new Error("Missing assignment write source");
            return { assignmentId, scheduleId, period: { startDate, endDate }, stored };
        })
        .sort((left, right) => left.scheduleId - right.scheduleId);
}

function participantResult(participant: Participant, writes: AssignmentWrite[], schedules: Map<number, Period>, period: Period) {
    const { source, edited, vector, sessions = [], signedSessions = [] } = participant;
    const assignments: ServiceRecordEditConfirmHouseholdAssignment[] = [];
    const assignmentPeriods: ServiceRecordEditPreviewAssignmentPeriod[] = [];
    for (const { assignmentId, scheduleId, stored } of writes) {
        // The union was built from these same writes.
        const after = schedules.get(scheduleId)!;
        const before = { startDate: stored.startDate, endDate: stored.endDate };
        const datesChanged = periodChanged(before, after);
        assignments.push({ assignmentId, scheduleId, ...after, datesChanged });
        if (datesChanged) assignmentPeriods.push({ assignmentId, employeeName: stored.employeeName, before, after });
    }

    const fingerprint = serviceRecordHouseholdRecordFingerprint(source);
    const storesPlan = !edited && source.plannedSessions === null && sessions.length === 0;
    const plan: ServiceRecordEditConfirmHouseholdParticipant = {
        caseId: source.caseId,
        fingerprint,
        ...period,
        assignments,
    };
    if (source.endDate !== period.endDate) {
        plan.finalizationDueAt = getServiceRecordFinalizationDueAt(new Date(`${period.endDate}T00:00:00.000Z`)).toISOString();
    }
    if (storesPlan) plan.materializedPlannedSessions = vector.map((entry) => ({ ...entry }));

    const preview: ServiceRecordEditPreviewHouseholdRecord = {
        record: recordRef(source),
        edited,
        fingerprint,
        period: { before: { startDate: source.startDate, endDate: source.endDate }, after: period },
        assignmentPeriods,
        storesPlan,
        ...(sessions.length > 0 ? { sessions } : {}),
        ...(signedSessions.length > 0 ? { signedSessions } : {}),
    };
    return { plan, preview };
}

export function planServiceRecordHouseholdEdit(input: ServiceRecordHouseholdEditInput): ServiceRecordHouseholdEditResult {
    const { source, preview, household } = input;
    if (preview.blockingReasons.length > 0) return { blockingReasons: [] };
    if (preview.warnings !== undefined) return { blockingReasons: [] };
    const changes = serviceRecordHouseholdMirrorChanges(preview);
    if (changes.sessions.length === 0) return { blockingReasons: [] };
    if (source.sharedHousehold !== true) return { blockingReasons: [] };
    if (household?.editedParticipates === false) return { blockingReasons: [] };
    if (household === undefined) return { blockingReasons: [reason("HOUSEHOLD_SOURCE_UNAVAILABLE")] };

    const blockingReasons: ServiceRecordEditPreviewBlockingReason[] = [];
    for (const { caseId, babyName, reason: exclusion } of [...household.nonParticipants].sort((a, b) => compare(a.caseId, b.caseId))) {
        if (exclusion === "finalized") blockingReasons.push(reason("HOUSEHOLD_SIBLING_FINALIZED", { caseId, babyName }));
        if (exclusion === "migration_review") blockingReasons.push(reason("HOUSEHOLD_SIBLING_BLOCKED", { caseId, babyName }));
    }

    const participants: Participant[] = [{ source, edited: true, vector: preview.after.sessions }];
    const siblings = [...household.participants].sort((a, b) => compare(a.source.caseId, b.source.caseId));
    for (const { source: sibling } of siblings) {
        const projection = siblingVector(sibling, input, changes);
        const record = recordRef(sibling);
        if (!("before" in projection)) {
            const code = projection.blockingReasons.length > 0 || projection.entries.length === 0
                ? "HOUSEHOLD_SIBLING_BLOCKED" : "HOUSEHOLD_SESSION_COUNT_MISMATCH";
            blockingReasons.push(reason(code, record));
            continue;
        }
        if (projection.blockingReasons.length > 0) {
            const firstIndexedReason = projection.blockingReasons.find(({ sessionIndex }) => sessionIndex !== undefined);
            blockingReasons.push(reason("HOUSEHOLD_SIBLING_BLOCKED", record, firstIndexedReason?.sessionIndex));
            continue;
        }

        const mirroredDates = new Map(projection.entries.map(({ sessionIndex, serviceDate }) => [sessionIndex, serviceDate]));
        const unmatched = changes.sessions.find(({ sessionIndex, serviceDate }) => mirroredDates.get(sessionIndex) !== serviceDate);
        if (unmatched) {
            blockingReasons.push(reason("HOUSEHOLD_SIBLING_BLOCKED", record, unmatched.sessionIndex));
            continue;
        }

        const sessions = movedSessionDates(projection.before, projection.entries);
        const movedIndexes = new Set(sessions.map(({ sessionIndex }) => sessionIndex));
        const signedSessions = projection.signatureSessions.filter(({ sessionIndex, hasSignature, submittedAt }) =>
            movedIndexes.has(sessionIndex) && (hasSignature === true || submittedAt !== null));
        participants.push({ source: sibling, edited: false, vector: projection.entries, sessions, signedSessions });
    }
    if (blockingReasons.length > 0) return { blockingReasons };
    participants.sort((a, b) => compare(a.source.caseId, b.source.caseId));

    const period = participants.map(({ vector }) => vectorPeriod(vector)).reduce(unionPeriod);
    const ownership = participants.map((participant) => {
        const { historicalOnly } = classifyPeriodOwnership(participant.source, participant.vector);
        const edgeEntries = participant.vector.filter((entry) => !historicalOnly.has(entry.assignmentId));
        return { participant, historicalOnly, edges: edgeEntries.length > 0 ? vectorPeriod(edgeEntries) : period };
    });
    const edges = ownership.map((row) => row.edges).reduce(unionPeriod);

    const writesByParticipant: Array<{ participant: Participant; writes: AssignmentWrite[] }> = [];
    const schedules = new Map<number, Period>();
    for (const { participant, historicalOnly } of ownership) {
        let writes: AssignmentWrite[];
        try {
            writes = participantWrites(participant, edges, historicalOnly);
        } catch (error) {
            if (!(error instanceof ServiceRecordEditConflictError)) throw error;
            const record = participant.edited ? undefined : recordRef(participant.source);
            return { blockingReasons: [reason("HOUSEHOLD_SIBLING_BLOCKED", record)] };
        }
        writesByParticipant.push({ participant, writes });
        for (const write of writes) {
            const current = schedules.get(write.scheduleId);
            schedules.set(write.scheduleId, current ? unionPeriod(current, write.period) : write.period);
        }
    }

    for (const { participant, writes } of writesByParticipant) {
        const newlyOverlaps = writes.some((left, index) => {
            // The union was built from these same writes.
            const leftAfter = schedules.get(left.scheduleId)!;
            return writes.some((right, otherIndex) => otherIndex > index
                && periodsOverlap(leftAfter, schedules.get(right.scheduleId)!)
                && !periodsOverlap(left.stored, right.stored));
        });
        if (newlyOverlaps) {
            blockingReasons.push(reason("HOUSEHOLD_SIBLING_BLOCKED", participant.edited ? undefined : recordRef(participant.source)));
        }
    }
    if (blockingReasons.length > 0) return { blockingReasons };

    const storedSchedules = new Map(source.assignments.map((row) => [row.scheduleId, row]));
    const schedulePlans: ServiceRecordEditConfirmHouseholdSchedule[] = [];
    const schedulePreviews: ServiceRecordEditPreviewHousehold["schedules"] = [];
    for (const [scheduleId, after] of [...schedules].sort(([left], [right]) => left - right)) {
        const stored = storedSchedules.get(scheduleId);
        // Each source includes an entry for every client schedule, even without an assignment row.
        if (!stored) throw new Error("A household write names a schedule absent from the edited source");
        const before = schedulePeriod(stored);
        const datesChanged = periodChanged(before, after);
        schedulePlans.push({ scheduleId, ...after, datesChanged });
        if (!datesChanged) continue;
        schedulePreviews.push({ scheduleId, employeeName: stored.primaryEmployeeName, before, after });

        if (stored.replaced === false && source.assignments.some((other) => {
            if (other.scheduleId === null || other.scheduleId === scheduleId || other.replaced !== false || other.scheduleTerminatedAt !== null) {
                return false;
            }
            const otherPeriod = schedules.get(other.scheduleId) ?? schedulePeriod(other);
            return otherPeriod.startDate <= after.endDate && otherPeriod.endDate >= after.startDate;
        })) {
            blockingReasons.push(reason("HOUSEHOLD_SCHEDULE_OVERLAP"));
        }
    }
    if (blockingReasons.length > 0) return { blockingReasons };

    const records = writesByParticipant.map(({ participant, writes }) => participantResult(participant, writes, schedules, period));
    const clientBefore = { startDate: source.client.startDate, endDate: source.client.endDate };
    return {
        blockingReasons,
        plan: {
            ...period,
            clientDatesChanged: periodChanged(clientBefore, period),
            schedules: schedulePlans,
            participants: records.map((item) => item.plan),
        },
        preview: {
            client: { before: clientBefore, after: period },
            schedules: schedulePreviews,
            records: records.map((item) => item.preview),
        },
    };
}
