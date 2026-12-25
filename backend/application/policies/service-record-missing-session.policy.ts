import {
    hasServiceDaysForGap,
    validateServiceRecordScheduleVector,
    type ServiceRecordPlannedSession,
} from "@babyjamjam/shared/utils/service-record-schedule";
import { UnsupportedKoreanHolidayYearError, type KrBusinessDayCalendar } from "domain/utils/business-days";
import { z } from "zod";
import type { MissingSessionAuditRow } from "infrastructure/database/repositories/admin-service-record-missing-session.repository";
import type { MissingSessionMove } from "interface/dto/admin-service-record-missing-session.dto";

const auditDetails = z.object({
    serviceDate: z.iso.date(),
    sessionIndex: z.number().int().positive(),
    moves: z.array(z.object({
        serviceDate: z.iso.date(),
        from: z.number().int().positive(),
        to: z.number().int().positive(),
    })).min(1),
});

const auditOrdering = z.object({ revisionNumber: z.number().int().nonnegative() });

export function readInsertionDetails(row: MissingSessionAuditRow) {
    const parsed = auditDetails.safeParse(row.afterPayload);
    if (!parsed.success) return null;
    const detail = parsed.data;
    if (detail.moves.some((move, offset) => move.from !== detail.sessionIndex + offset
        || move.to !== move.from + 1
        || move.serviceDate <= (detail.moves[offset - 1]?.serviceDate ?? detail.serviceDate))) return null;
    return detail;
}

export function currentSessionIndexAfterInsertions(
    sessionIndex: number,
    revision: { revisionNumber: number; confirmedAt: Date },
    newestFirst: readonly MissingSessionAuditRow[],
): number {
    for (const row of [...newestFirst].reverse()) {
        // Revision confirmed_at can be a transaction timestamp from before a
        // lock wait. The revision-number watermark was read under the case lock.
        const ordering = auditOrdering.safeParse(row.beforePayload);
        const later = ordering.success ? revision.revisionNumber <= ordering.data.revisionNumber
            : revision.confirmedAt < row.createdAt;
        if (!later) continue;
        const move = readInsertionDetails(row)?.moves.find(({ from }) => from === sessionIndex);
        if (move) sessionIndex = move.to;
    }
    return sessionIndex;
}

export interface MissingSessionDay {
    id: string;
    branchId: string;
    caseSessionIndex: number | null;
    sessionIndex: number;
    scheduleId: number | null;
    employeeId: number | null;
    serviceDate: Date;
    locked: boolean;
    submittedAt: Date | null;
}

export interface MissingSessionAssignment {
    id: string;
    scheduleId: number;
    employeeId: number;
    employeeName: string;
    startDate: string;
    endDate: string;
    provenanceVersion: string;
}

export interface MissingSessionSource {
    branchId: string;
    startDate: string;
    endDate: string;
    totalSessions: number;
    activeScheduleId: number;
    days: MissingSessionDay[];
    activeAssignments: MissingSessionAssignment[];
    planned: ServiceRecordPlannedSession[] | null;
}

interface SessionUpdate {
    day: MissingSessionDay;
    caseSessionIndex: number;
    sessionIndex: number;
}

export interface MissingSessionPlan {
    serviceDate: string;
    sessionIndex: number;
    assignment: MissingSessionAssignment;
    moves: MissingSessionMove[];
    updates: SessionUpdate[];
    planned: ServiceRecordPlannedSession[] | null;
}

export function missingSessionDate(date: Date): string {
    return date.toISOString().slice(0, 10);
}

function offsetDate(date: string, days: 1 | -1): string {
    const next = new Date(date);
    next.setUTCDate(next.getUTCDate() + days);
    return missingSessionDate(next);
}

function coveringAssignments(assignments: MissingSessionAssignment[], date: string): MissingSessionAssignment[] {
    return assignments.filter(({ startDate, endDate }) => startDate <= date && date <= endDate);
}

/** Model the two immediate PostgreSQL unique constraints in actual statement order. */
function keysAllowInsertion(
    days: MissingSessionDay[],
    updates: SessionUpdate[],
    scheduleId: number,
    index: number,
    nextOpenIndex: number,
    nextOwner: MissingSessionAssignment | undefined,
): boolean {
    const caseKeys = new Set(days.map((day) => day.caseSessionIndex));
    const scheduleKey = (schedule: number, session: number) => `${schedule}/${session}`;
    const occupiedSchedules = days.flatMap((day) => day.scheduleId === null
        ? [] : [scheduleKey(day.scheduleId, day.sessionIndex)]);
    const scheduleKeys = new Set(occupiedSchedules);
    if (scheduleKeys.size !== occupiedSchedules.length) return false;
    const reserve = (caseIndex: number, schedule: number | null, scheduleIndex: number): boolean => {
        const key = schedule === null ? null : scheduleKey(schedule, scheduleIndex);
        if (caseKeys.has(caseIndex) || (key !== null && scheduleKeys.has(key))) return false;
        caseKeys.add(caseIndex);
        if (key !== null) scheduleKeys.add(key);
        return true;
    };
    for (const update of updates) {
        const { day } = update;
        caseKeys.delete(day.caseSessionIndex);
        if (day.scheduleId !== null) scheduleKeys.delete(scheduleKey(day.scheduleId, day.sessionIndex));
        if (!reserve(update.caseSessionIndex, day.scheduleId, update.sessionIndex)) return false;
    }
    if (!reserve(index, scheduleId, index)) return false;
    if (!nextOwner) return true;

    // A caregiver creates the next row with aligned indices. If a draft
    // already exists at that index, its own key is released by its upsert.
    const nextDraft = updates.find((update) => update.caseSessionIndex === nextOpenIndex);
    const nextKey = scheduleKey(nextOwner.scheduleId, nextOpenIndex);
    return !scheduleKeys.has(nextKey) || Boolean(nextDraft
        && nextDraft.day.scheduleId === nextOwner.scheduleId && nextDraft.sessionIndex === nextOpenIndex);
}

function insertIntoPlannedVector(
    source: MissingSessionSource,
    date: string,
    index: number,
    assignment: MissingSessionAssignment,
    calendar: KrBusinessDayCalendar,
): ServiceRecordPlannedSession[] | null {
    if (!source.planned) return null;
    const inserted = {
        sessionIndex: index,
        serviceDate: date,
        originalDate: date,
        assignmentId: assignment.id,
        scheduleId: assignment.scheduleId,
        employeeId: assignment.employeeId,
        provenanceVersion: assignment.provenanceVersion,
    };
    const plan = [...source.planned.slice(0, index - 1), inserted, ...source.planned.slice(index - 1, -1)]
        .map((entry, offset) => ({ ...entry, sessionIndex: offset + 1 }));
    // Index N has already been proved unused. Preserve actual day dates and
    // their ownership, even if an older plan still has a draft's prior date.
    for (const day of source.days) {
        const oldIndex = day.caseSessionIndex!;
        const entry = plan[(oldIndex < index ? oldIndex : oldIndex + 1) - 1]!;
        if (entry.scheduleId !== day.scheduleId || entry.employeeId !== day.employeeId) return null;
        if (oldIndex >= index) entry.serviceDate = missingSessionDate(day.serviceDate);
        else if (entry.serviceDate !== missingSessionDate(day.serviceDate)) return null;
    }
    try {
        return validateServiceRecordScheduleVector(plan, source.totalSessions, calendar, { persisted: true });
    } catch {
        return null;
    }
}

function planForDate(
    source: MissingSessionSource,
    date: string,
    calendar: KrBusinessDayCalendar,
): MissingSessionPlan | null {
    const owners = coveringAssignments(source.activeAssignments, date);
    const [assignment] = owners;
    if (owners.length !== 1 || assignment?.scheduleId !== source.activeScheduleId) return null;
    const firstLater = source.days.findIndex((day) => missingSessionDate(day.serviceDate) > date);
    if (firstLater < 1) return null;
    const suffix = source.days.slice(firstLater);
    const index = suffix[0]!.caseSessionIndex!;
    if (suffix.some((day, offset) => day.caseSessionIndex !== index + offset
        || day.scheduleId === null || day.employeeId === null
        || day.sessionIndex >= 2_147_483_647)) return null;
    if (!hasServiceDaysForGap({
        sessionIndex: index,
        serviceDate: date,
        rows: source.days.map((day) => ({
            sessionIndex: day.caseSessionIndex! < index ? day.caseSessionIndex! : day.caseSessionIndex! + 1,
            serviceDate: missingSessionDate(day.serviceDate),
        })),
        calendar,
        first: source.startDate,
        last: source.endDate,
    })) return null;
    const updates = suffix.map((day, offset) => ({
        day, caseSessionIndex: index + offset + 1, sessionIndex: day.sessionIndex + 1,
    })).reverse();
    const planned = insertIntoPlannedVector(source, date, index, assignment, calendar);
    if (source.planned && !planned) return null;
    const lastSubmitted = updates.find(({ day }) => day.locked);
    if (!lastSubmitted) return null;
    const nextOpenIndex = lastSubmitted.caseSessionIndex + 1;
    let nextOwner: MissingSessionAssignment | undefined;
    if (nextOpenIndex <= source.totalSessions) {
        const existing = updates.find(({ caseSessionIndex }) => caseSessionIndex === nextOpenIndex);
        const lastDate = missingSessionDate(lastSubmitted.day.serviceDate);
        const current = source.activeAssignments.find(({ scheduleId }) => scheduleId === source.activeScheduleId);
        if (!current) return null;
        const nextDate = existing ? missingSessionDate(existing.day.serviceDate)
            : planned?.[nextOpenIndex - 1]?.serviceDate
                ?? calendar.nextBusinessDay(current.startDate > lastDate ? offsetDate(current.startDate, -1) : lastDate);
        const nextOwners = coveringAssignments(source.activeAssignments, nextDate);
        nextOwner = nextOwners[0];
        if (nextDate > source.endDate || nextOwners.length !== 1
            || nextOwner?.scheduleId !== source.activeScheduleId) return null;
    }
    if (!keysAllowInsertion(source.days, updates, assignment.scheduleId, index, nextOpenIndex, nextOwner)) return null;
    return {
        serviceDate: date,
        sessionIndex: index,
        assignment,
        updates,
        planned,
        moves: suffix.map((day) => ({
            serviceDate: missingSessionDate(day.serviceDate),
            from: day.caseSessionIndex!,
            to: day.caseSessionIndex! + 1,
        })),
    };
}

export function eligibleMissingSessionPlans(
    source: MissingSessionSource,
    calendar: KrBusinessDayCalendar,
    today: string,
): MissingSessionPlan[] {
    const { days, totalSessions } = source;
    const submitted = days.filter((day) => day.locked && day.submittedAt !== null);
    if (submitted.length < 2 || days.some((day, offset) => day.branchId !== source.branchId
        || day.caseSessionIndex === null || day.caseSessionIndex < 1 || day.caseSessionIndex >= totalSessions
        || day.sessionIndex < 1
        || (offset > 0 && (days[offset - 1]!.caseSessionIndex! >= day.caseSessionIndex
            || days[offset - 1]!.serviceDate >= day.serviceDate)))) return [];

    const occupied = new Set(days.map(({ serviceDate }) => missingSessionDate(serviceDate)));
    const start = offsetDate(missingSessionDate(submitted[0]!.serviceDate), 1);
    const end = missingSessionDate(submitted.at(-1)!.serviceDate);
    const plans: MissingSessionPlan[] = [];
    try {
        for (let date = start > source.startDate ? start : source.startDate;
            date < end && date <= source.endDate && date <= today; date = offsetDate(date, 1)) {
            if (occupied.has(date) || !calendar.isBusinessDay(date)) continue;
            const plan = planForDate(source, date, calendar);
            if (plan) plans.push(plan);
        }
    } catch (error) {
        if (!(error instanceof UnsupportedKoreanHolidayYearError)) throw error;
        return [];
    }
    return plans;
}
