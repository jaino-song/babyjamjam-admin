import { createHash } from "node:crypto";
import type { ProblemCode } from "@babyjamjam/shared/errors/problem-details";
import type {
    ClientEndDateChangeDecisionKind,
    ClientEndDateChangeKind,
    ClientEndDateChangePeriod,
    ServiceRecordEditPreviewAssignmentPeriod,
    ServiceRecordEditPreviewBlockingReason,
    ServiceRecordEditPreviewPeriod,
    ServiceRecordEditPreviewView,
} from "@babyjamjam/shared/types/service-record";
import type { ClientEndDateChangeFacts, ServiceRecordEditSource } from "domain/repositories/service-record-edit.repository.interface";
import { calcStartDateBusinessDays, type KrBusinessDayCalendar } from "domain/utils/business-days";
import {
    documentScopeForPreview,
    signatureMetadataForPreview,
    vectorDates,
    type resolveServiceRecordScheduleProjection,
} from "./service-record-edit-preview.policy";
import { serviceRecordHouseholdRecordFingerprint } from "./service-record-household-edit.policy";
import type { SessionCutFields } from "domain/services/client-session-cut";

export interface ClientEndDateChangeCase {
    caseId: string;
    version: number;
    requiredSessionCount: number | null;
    trimBlocked?: boolean;
    planned: Array<{ sessionIndex: number; serviceDate: string }>;
    blockingReasons: ServiceRecordEditPreviewBlockingReason[];
    rows: Array<{ sessionIndex: number; serviceDate: string; submitted: boolean }>;
}

type FinalizedCase = Pick<ClientEndDateChangeFacts["cases"][number], "caseId" | "status" | "version" | "sessionDates">;

export interface ClientEndDateChangeInput {
    clientId: number;
    client: ClientEndDateChangePeriod["before"] & SessionCutFields & {
        serviceDays: { saturday: boolean; sunday: boolean; holiday: boolean };
    };
    liveSchedule: ClientEndDateChangeFacts["liveSchedule"];
    requestedEndDate: string;
    calendar: Pick<KrBusinessDayCalendar, "isBusinessDay" | "shiftBusinessDays" | "calcEndDateBusinessDays">;
    finalizedCases: FinalizedCase[];
    retiredSubmittedDates: string[];
    archivedSubmission: boolean;
    cases: ClientEndDateChangeCase[];
}

export interface TrimCase {
    caseId: string;
    before: number;
    after: number;
    removedSessionIndexes: number[];
}

export interface ClientEndDateChangeClassification {
    kind: ClientEndDateChangeKind;
    refusalCode: ProblemCode | null;
    decisionKey: string | null;
    period: ClientEndDateChangePeriod;
    sessionCount: number | null;
    slide: {
        startDate: string;
        cases: Array<{ caseId: string; mode: "MOVE" | "CONFIRM_STARTED" }>;
    } | null;
    trim: TrimCase[] | null;
}

function indexesAscending(left: number, right: number): number {
    return left - right;
}

function endsBeforeLiveScheduleStart(liveSchedule: ClientEndDateChangeInput["liveSchedule"], requestedEndDate: string): boolean {
    return liveSchedule !== null && liveSchedule.startDate > requestedEndDate;
}

export function trimCaseAtDate(
    entry: Pick<ClientEndDateChangeCase, "caseId" | "planned" | "blockingReasons" | "rows">,
    endDate: string,
    count: number,
):
    | { kind: "trim"; case: TrimCase }
    | { kind: "blocked_projection" }
    | { kind: "conflict"; code: ProblemCode } {
    if (entry.blockingReasons.length > 0) return { kind: "blocked_projection" };
    const submitted = new Set(entry.rows.filter((row) => row.submitted).map((row) => row.sessionIndex));
    const removed = entry.planned
        .filter(({ sessionIndex, serviceDate }) => serviceDate > endDate && !submitted.has(sessionIndex))
        .map(({ sessionIndex }) => sessionIndex)
        .sort(indexesAscending);
    const after = count - removed.length;
    if (after < 1 || [...submitted].some((index) => index > after)) {
        return { kind: "conflict", code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" };
    }
    if (removed.some((index, offset) => index !== after + 1 + offset)) {
        return { kind: "conflict", code: "REQUEST_CONFLICT" };
    }
    return { kind: "trim", case: { caseId: entry.caseId, before: count, after, removedSessionIndexes: removed } };
}

function evaluateTrim(cases: ClientEndDateChangeCase[], endDate: string, count: number):
    | { kind: "trim"; cases: TrimCase[] }
    | { kind: "blocked_projection" }
    | { kind: "conflict"; code: ProblemCode } {
    const trim: TrimCase[] = [];
    for (const entry of cases) {
        const result = trimCaseAtDate(entry, endDate, count);
        if (result.kind !== "trim") return result;
        trim.push(result.case);
    }

    const first = trim[0];
    if (first && trim.some(({ after }) => after !== first.after)) {
        return { kind: "conflict", code: "CLIENT_END_DATE_SESSION_COUNT_MISMATCH" };
    }
    return { kind: "trim", cases: trim };
}

function decisionKey(
    input: ClientEndDateChangeInput,
    kind: ClientEndDateChangeDecisionKind,
    count: number,
    slide: ClientEndDateChangeClassification["slide"],
    trim: ClientEndDateChangeClassification["trim"],
): string {
    const { startDate, endDate, duration, fullPrice, grant, actualPrice, serviceDays } = input.client;
    const afterCounts = new Map(trim?.map(({ caseId, after }) => [caseId, after]));
    const byCaseId = (a: { caseId: string }, b: { caseId: string }) => a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0;
    const sortedCases = [...input.cases].sort(byCaseId);
    const finalizedCases = [...input.finalizedCases].sort(byCaseId).map(({ caseId, version, status }) => [caseId, version, status]);
    const tuple = [
        kind === "TRIM" ? 2 : 1, input.clientId, startDate, endDate, duration,
        ...(kind === "TRIM" ? [fullPrice, grant, actualPrice] : []),
        serviceDays.saturday ? 1 : 0, serviceDays.sunday ? 1 : 0, serviceDays.holiday ? 1 : 0,
        input.requestedEndDate, kind, slide?.startDate ?? null,
        sortedCases.map(({ caseId, version, rows }) => [
            caseId, version, count, afterCounts.get(caseId) ?? count,
            rows.filter(({ submitted }) => submitted).map(({ sessionIndex }) => sessionIndex).sort(indexesAscending),
            rows.filter(({ submitted }) => !submitted).map(({ sessionIndex }) => sessionIndex).sort(indexesAscending),
        ]),
        [...input.retiredSubmittedDates].sort(),
    ];
    // Keep existing preview keys valid for clients without finalized cases.
    if (finalizedCases.length > 0) tuple.push(finalizedCases);
    return createHash("sha256").update(JSON.stringify(tuple)).digest("hex");
}

export function classifyClientEndDateChange(input: ClientEndDateChangeInput): ClientEndDateChangeClassification {
    const { client, liveSchedule, cases, calendar, finalizedCases, retiredSubmittedDates, requestedEndDate } = input;
    const { startDate, endDate } = client;
    const count = cases[0] ? cases[0].requiredSessionCount : client.duration;
    const before = { startDate, endDate };
    const none: ClientEndDateChangeClassification = {
        kind: "NONE", refusalCode: null, decisionKey: null,
        period: { before, after: before }, sessionCount: null, slide: null, trim: null,
    };
    const refuse = (refusalCode: ProblemCode): ClientEndDateChangeClassification => ({
        ...none, kind: "REFUSED", refusalCode,
    });

    if (startDate === null || endDate === null || count === null
        || cases.some(({ requiredSessionCount }) => requiredSessionCount === null)) return none;
    if (endDate === requestedEndDate) return none;
    if (finalizedCases.some(({ status }) => status === "FINALIZING")) return refuse("SERVICE_RECORD_FINALIZED");

    const decide = (
        kind: ClientEndDateChangeDecisionKind,
        slide: ClientEndDateChangeClassification["slide"] = null,
        trim: ClientEndDateChangeClassification["trim"] = null,
    ): ClientEndDateChangeClassification => ({
        ...none, kind, slide, trim, sessionCount: count,
        period: { before, after: { startDate: slide?.startDate ?? startDate, endDate: requestedEndDate } },
        decisionKey: decisionKey(input, kind, count, slide, trim),
    });

    try {
        if (!calendar.isBusinessDay(requestedEndDate)) return refuse("CLIENT_END_DATE_NOT_SERVICE_DAY");
        if (cases.some(({ requiredSessionCount }) => requiredSessionCount !== count)) {
            return refuse("CLIENT_END_DATE_SESSION_COUNT_MISMATCH");
        }

        const submittedDates = cases.flatMap(({ rows }) =>
            rows.filter(({ submitted }) => submitted).map(({ serviceDate }) => serviceDate));
        submittedDates.push(...retiredSubmittedDates, ...finalizedCases.flatMap(({ sessionDates }) => sessionDates));
        if (submittedDates.length === 0 && finalizedCases.length === 0 && !input.archivedSubmission) {
            const nextStart = calcStartDateBusinessDays(calendar, requestedEndDate, count);
            if (!nextStart) return refuse("CLIENT_SERVICE_PERIOD_UNCOMPUTABLE");
            if (nextStart === startDate
                && !cases.some(({ planned }) => planned.some(({ serviceDate }) => serviceDate > requestedEndDate))) return none;
            return decide("SLIDE", {
                startDate: nextStart,
                cases: cases.map(({ caseId, rows }) => ({ caseId, mode: rows.length > 0 ? "MOVE" : "CONFIRM_STARTED" })),
            });
        }

        if (submittedDates.some((date) => date > requestedEndDate)) {
            return refuse("SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION");
        }
        if (endsBeforeLiveScheduleStart(liveSchedule, requestedEndDate)) {
            return refuse("REQUEST_CONFLICT");
        }
        if (requestedEndDate < startDate) return refuse("REQUEST_CONFLICT");

        if (requestedEndDate < endDate) {
            const trim = evaluateTrim(cases, requestedEndDate, count);
            if (trim.kind === "blocked_projection") return refuse("REQUEST_CONFLICT");
            if (trim.kind === "conflict") return refuse(trim.code);
            if (cases.some(({ trimBlocked }) => trimBlocked === true)
                && trim.cases.some(({ removedSessionIndexes }) => removedSessionIndexes.length > 0)) {
                return refuse("REQUEST_CONFLICT");
            }
            return decide("TRIM", null, trim.cases);
        }

        return decide("EXTEND");
    } catch {
        return refuse("CLIENT_SERVICE_PERIOD_UNCOMPUTABLE");
    }
}

export interface ClientEndDateChangeCaseViewInput {
    source: ServiceRecordEditSource;
    projection: ReturnType<typeof resolveServiceRecordScheduleProjection>;
}

export function clientEndDateChangeCase({ source, projection }: ClientEndDateChangeCaseViewInput): ClientEndDateChangeCase {
    return {
        caseId: source.caseId,
        version: source.caseVersion,
        requiredSessionCount: source.requiredSessionCount,
        planned: projection.entries,
        blockingReasons: projection.blockingReasons,
        rows: source.sessions.map(({ sessionIndex, serviceDate, locked }) => ({ sessionIndex, serviceDate, submitted: locked })),
    };
}

function assignmentPeriods(
    source: ServiceRecordEditSource,
    liveSchedule: ClientEndDateChangeInput["liveSchedule"],
    requestedEndDate: string,
): ServiceRecordEditPreviewAssignmentPeriod[] {
    if (!liveSchedule) return [];
    const live = source.assignments.find(({ scheduleId }) => scheduleId === liveSchedule.scheduleId);
    if (!live || live.id === null || liveSchedule.endDate === requestedEndDate) return [];
    return [{
        assignmentId: live.id,
        employeeName: live.employeeName,
        before: { startDate: liveSchedule.startDate, endDate: liveSchedule.endDate },
        after: { startDate: liveSchedule.startDate, endDate: requestedEndDate },
    }];
}

function trimFields(trim: TrimCase | undefined): Pick<ServiceRecordEditPreviewView, "removedSessionIndexes" | "sessionCount"> {
    return trim && trim.removedSessionIndexes.length > 0 ? {
        removedSessionIndexes: trim.removedSessionIndexes,
        sessionCount: { before: trim.before, after: trim.after },
    } : {};
}

export function buildClientEndDateChangeView({
    classification, requestedEndDate, client, liveSchedule, cases, finalizedCase,
}: {
    classification: ClientEndDateChangeClassification;
    requestedEndDate: string;
    client: ClientEndDateChangePeriod["before"] & { fetalConfirmation: string | null };
    liveSchedule: ClientEndDateChangeInput["liveSchedule"];
    cases: ClientEndDateChangeCaseViewInput[];
    finalizedCase?: ClientEndDateChangeCaseViewInput;
}): ServiceRecordEditPreviewView | null {
    const primary = cases[0] ?? finalizedCase;
    const { startDate, endDate } = client;
    if (!primary || startDate === null || endDate === null) return null;

    const count = primary.source.requiredSessionCount;
    const conflictCases = cases.length > 0 && classification.kind === "REFUSED" && classification.refusalCode === "REQUEST_CONFLICT"
        ? cases.map(clientEndDateChangeCase) : null;
    // A start-date conflict wins before any trim check. Otherwise, only a
    // projection blocker as the first failing trim check in rank order gives a view.
    const blockedProjection = conflictCases !== null && count !== null
        && !endsBeforeLiveScheduleStart(liveSchedule, requestedEndDate)
        && requestedEndDate >= startDate
        && evaluateTrim(conflictCases, requestedEndDate, count).kind === "blocked_projection";
    if (!blockedProjection && classification.kind !== "TRIM" && classification.kind !== "EXTEND") return null;

    const trimByCase = new Map(classification.trim?.map((trim) => [trim.caseId, trim]));
    const recordPeriod = (source: ServiceRecordEditSource): ServiceRecordEditPreviewPeriod => ({
        before: { startDate: source.startDate, endDate: source.endDate },
        after: blockedProjection
            ? { startDate, endDate }
            : { startDate: source.startDate ?? startDate, endDate: requestedEndDate },
    });
    const recordAssignments = (source: ServiceRecordEditSource): ServiceRecordEditPreviewAssignmentPeriod[] =>
        !blockedProjection && client.fetalConfirmation === "CONFIRMED" ? assignmentPeriods(source, liveSchedule, requestedEndDate) : [];
    const primaryTrim = trimByCase.get(primary.source.caseId);
    const before = vectorDates(primary.projection.entries);
    const blockingReasons = blockedProjection ? cases.flatMap(({ projection }) => projection.blockingReasons) : [];

    return {
        before,
        after: primaryTrim ? vectorDates(primary.projection.entries.filter(({ sessionIndex }) => sessionIndex <= primaryTrim.after)) : before,
        ...trimFields(primaryTrim),
        requiredSessionCount: count,
        period: recordPeriod(primary.source),
        contentChanges: { headerChanged: false, changedSessionIndexes: [] },
        impactedAssignments: [],
        assignmentPeriods: recordAssignments(primary.source),
        documentScope: documentScopeForPreview(primary.source),
        signatureMetadata: signatureMetadataForPreview(primary.source, blockingReasons),
        blockingReasons,
        ...(cases.length > 1 ? {
            household: {
                client: { before: { startDate, endDate }, after: { startDate, endDate: requestedEndDate } },
                schedules: [],
                records: cases.map(({ source }, index) => ({
                    record: { caseId: source.caseId, babyName: source.header.babyName },
                    edited: index === 0,
                    fingerprint: serviceRecordHouseholdRecordFingerprint(source),
                    period: recordPeriod(source),
                    assignmentPeriods: recordAssignments(source),
                    storesPlan: false,
                    ...trimFields(trimByCase.get(source.caseId)),
                })),
            },
        } : {}),
    };
}
