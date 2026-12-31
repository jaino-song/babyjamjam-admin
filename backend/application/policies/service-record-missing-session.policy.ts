import {
    hasServiceDaysForGap,
    validateServiceRecordScheduleVector,
    type ServiceRecordPlannedSession,
} from "@babyjamjam/shared/utils/service-record-schedule";
import { UnsupportedKoreanHolidayYearError, type KrBusinessDayCalendar } from "domain/utils/business-days";
import { z } from "zod";
import type { MissingSessionAuditRow } from "infrastructure/database/repositories/admin-service-record-missing-session.repository";
import type { MissingSessionMove } from "interface/dto/admin-service-record-missing-session.dto";

const plannedSlot = z.object({
    sessionIndex: z.number().int().positive(),
    serviceDate: z.iso.date(),
    originalDate: z.iso.date(),
    scheduleId: z.number().int().positive(),
    employeeId: z.number().int().positive(),
    assignmentId: z.string().min(1),
    provenanceVersion: z.string().min(1),
});

const savedTail = plannedSlot.extend({
    displaced: z.array(plannedSlot.extend({ shiftedDate: z.iso.date() })).optional(),
});
type SavedTail = z.infer<typeof savedTail>;

const auditDetails = z.object({
    action: z.enum(["insert", "undo"]).optional(),
    serviceDate: z.iso.date(),
    sessionIndex: z.number().int().positive(),
    moves: z.array(z.object({
        serviceDate: z.iso.date(),
        from: z.number().int().positive(),
        to: z.number().int().positive(),
    })),
});

const auditOrdering = z.object({ revisionNumber: z.number().int().nonnegative() });

function readMovement(row: MissingSessionAuditRow) {
    const parsed = auditDetails.safeParse(row.afterPayload);
    if (!parsed.success) return null;
    const detail = parsed.data;
    const undo = detail.action === "undo";
    if (detail.moves.some((move, offset) => move.from !== detail.sessionIndex + offset + Number(undo)
        || move.to !== move.from + (undo ? -1 : 1)
        || move.serviceDate <= (detail.moves[offset - 1]?.serviceDate ?? detail.serviceDate))) return null;
    return detail;
}

export function readInsertionDetails(row: MissingSessionAuditRow) {
    const detail = readMovement(row);
    if (!detail || detail.action === "undo" || !detail.moves.length) return null;
    const { serviceDate, sessionIndex, moves } = detail;
    return { serviceDate, sessionIndex, moves };
}

/** Each insert consumes the last planned slot, irrespective of where it was added.
 * Undo restores the last consumed slot even when removing an older blank first. */
export function readRemovalTail(newestFirst: readonly MissingSessionAuditRow[]): SavedTail | null {
    let removed = 0;
    const deferred: NonNullable<SavedTail["displaced"]> = [];
    for (const row of newestFirst) {
        const detail = readMovement(row);
        if (!detail) return null;
        if (detail.action === "undo") {
            // An out-of-order undo can restore a tail before a later holiday
            // blank is removed. Keep dates still displaced by that blank.
            const undo = z.object({ restoreTail: savedTail.nullish() }).safeParse(row.afterPayload);
            if (!undo.success) return null;
            deferred.push(...(undo.data.restoreTail?.displaced ?? []));
            removed++;
        } else if (removed > 0) {
            removed--;
        } else {
            const result = z.object({ restoreTail: savedTail }).safeParse(row.afterPayload);
            if (!result.success) return null;
            const tail = result.data.restoreTail;
            if (deferred.length) tail.displaced = [...deferred, ...(tail.displaced ?? [])];
            return tail;
        }
    }
    return null;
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
        const move = readMovement(row)?.moves.find(({ from }) => from === sessionIndex);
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
    restoreTail?: SavedTail | null;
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

type SessionKeys = Pick<MissingSessionDay, "caseSessionIndex" | "scheduleId" | "sessionIndex">;

/** Model the two immediate PostgreSQL unique constraints in actual statement order. */
function keysAllowChanges(
    days: MissingSessionDay[],
    updates: SessionUpdate[],
    scheduleId: number,
    index: number | null,
    nextOpenIndex: number,
    totalSessions: number,
): boolean {
    const caseKeys = new Map<number | null, boolean>();
    const scheduleKey = (schedule: number, session: number) => `${schedule}/${session}`;
    const scheduleKeys = new Map<string, SessionKeys>();
    const reserve = (row: SessionKeys, locked: boolean): boolean => {
        const { caseSessionIndex, scheduleId, sessionIndex } = row;
        const key = scheduleId === null ? null : scheduleKey(scheduleId, sessionIndex);
        if (caseKeys.has(caseSessionIndex) || (key !== null && scheduleKeys.has(key))) return false;
        caseKeys.set(caseSessionIndex, locked);
        if (key !== null) scheduleKeys.set(key, row);
        return true;
    };
    for (const day of days) {
        if (!reserve(day, day.locked)) return false;
    }
    for (const { day, caseSessionIndex, sessionIndex } of updates) {
        caseKeys.delete(day.caseSessionIndex);
        if (day.scheduleId !== null) scheduleKeys.delete(scheduleKey(day.scheduleId, day.sessionIndex));
        if (!reserve({ caseSessionIndex, scheduleId: day.scheduleId, sessionIndex }, day.locked)) return false;
    }
    if (index !== null && !reserve({ caseSessionIndex: index, scheduleId, sessionIndex: index }, false)) return false;

    // Drafts and gaps write aligned keys. A later slot can only open once
    // every slot from nextOpenIndex up to that slot has been submitted, so
    // those rows will have released their legacy keys. Older drafts can be
    // skipped, and editing a locked row preserves its key.
    for (const { scheduleId: ownerScheduleId, caseSessionIndex, sessionIndex } of scheduleKeys.values()) {
        if (ownerScheduleId !== scheduleId || sessionIndex > totalSessions
            || caseSessionIndex === sessionIndex || caseKeys.get(sessionIndex)) continue;
        const ownerSubmitsFirst = caseSessionIndex !== null && caseSessionIndex >= nextOpenIndex
            && caseSessionIndex < sessionIndex && !caseKeys.get(caseSessionIndex);
        if (!ownerSubmitsFirst) return false;
    }
    return true;
}

function insertIntoPlannedVector(
    source: MissingSessionSource,
    date: string,
    index: number,
    assignment: MissingSessionAssignment,
    calendar: KrBusinessDayCalendar,
    restoreTail: SavedTail | null,
    append: boolean,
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
    // A late next-session exception can overtake several unrecorded plan
    // dates. Only move overlapping future slots, retaining irregular gaps.
    if (append) {
        for (let i = index; i < plan.length; i++) {
            const slot = plan[i]!;
            if (slot.serviceDate > plan[i - 1]!.serviceDate) break;
            slot.serviceDate = calendar.nextBusinessDay(plan[i - 1]!.serviceDate);
        }
    }
    // Index N has already been proved unused. Preserve actual day dates and
    // their ownership, even if an older plan still has a draft's prior date.
    for (const day of source.days) {
        const oldIndex = day.caseSessionIndex!;
        const entry = plan[(oldIndex < index ? oldIndex : oldIndex + 1) - 1]!;
        if (entry.scheduleId !== day.scheduleId || entry.employeeId !== day.employeeId) return null;
        if (oldIndex >= index) entry.serviceDate = missingSessionDate(day.serviceDate);
        else if (entry.serviceDate !== missingSessionDate(day.serviceDate)) return null;
    }
    if (restoreTail) {
        const displaced = plan.slice(index).flatMap((entry, offset) => {
            const previous = source.planned![index - 1 + offset]!;
            return entry.serviceDate === previous.serviceDate ? [] : [{ ...previous, shiftedDate: entry.serviceDate }];
        });
        if (displaced.length) restoreTail.displaced = displaced;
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
    allowNext = false,
): MissingSessionPlan | null {
    const owners = coveringAssignments(source.activeAssignments, date);
    const [assignment] = owners;
    if (owners.length !== 1 || assignment?.scheduleId !== source.activeScheduleId) return null;
    const firstLater = source.days.findIndex((day) => missingSessionDate(day.serviceDate) > date);
    const append = firstLater === -1 && allowNext;
    if (!append && firstLater < 1) return null;
    const suffix = append ? [] : source.days.slice(firstLater);
    const previous = source.days.at(-1);
    if (append && previous && !previous.locked) return null;
    const index = append ? (previous?.caseSessionIndex ?? 0) + 1 : suffix[0]!.caseSessionIndex!;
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
    const restoreTail = source.planned ? { ...source.planned.at(-1)! } : null;
    const planned = insertIntoPlannedVector(source, date, index, assignment, calendar, restoreTail, append);
    if (source.planned && !planned) return null;
    const lastSubmitted = updates.find(({ day }) => day.locked);
    if (!lastSubmitted && !append) return null;
    const nextOpenIndex = lastSubmitted ? lastSubmitted.caseSessionIndex + 1 : index;
    if (lastSubmitted && nextOpenIndex <= source.totalSessions) {
        const existing = updates.find(({ caseSessionIndex }) => caseSessionIndex === nextOpenIndex);
        const lastDate = missingSessionDate(lastSubmitted.day.serviceDate);
        const current = source.activeAssignments.find(({ scheduleId }) => scheduleId === source.activeScheduleId);
        if (!current) return null;
        const nextDate = existing ? missingSessionDate(existing.day.serviceDate)
            : planned?.[nextOpenIndex - 1]?.serviceDate
                ?? calendar.nextBusinessDay(current.startDate > lastDate ? offsetDate(current.startDate, -1) : lastDate);
        const nextOwners = coveringAssignments(source.activeAssignments, nextDate);
        if (nextDate > source.endDate || nextOwners.length !== 1
            || nextOwners[0]?.scheduleId !== source.activeScheduleId) return null;
    }
    if (!keysAllowChanges(source.days, updates, assignment.scheduleId, index, nextOpenIndex, source.totalSessions)) return null;
    return {
        serviceDate: date,
        sessionIndex: index,
        assignment,
        updates,
        restoreTail,
        planned,
        moves: suffix.map((day) => ({
            serviceDate: missingSessionDate(day.serviceDate),
            from: day.caseSessionIndex!,
            to: day.caseSessionIndex! + 1,
        })),
    };
}

function validRows(source: MissingSessionSource, maxIndex: number): boolean {
    const { days } = source;
    return !days.some((day, offset) => day.branchId !== source.branchId
        || day.caseSessionIndex === null || day.caseSessionIndex < 1 || day.caseSessionIndex > maxIndex
        || day.sessionIndex < 1
        || (offset > 0 && (days[offset - 1]!.caseSessionIndex! >= day.caseSessionIndex
            || days[offset - 1]!.serviceDate >= day.serviceDate)));
}

export function eligibleMissingSessionPlans(
    source: MissingSessionSource,
    calendar: KrBusinessDayCalendar,
    today: string,
    options: { confirmedDate?: string; includeNext?: boolean } = {},
): MissingSessionPlan[] {
    const { days, totalSessions } = source;
    if (totalSessions < 1 || !validRows(source, totalSessions - 1)) return [];
    const submitted = days.filter((day) => day.locked && day.submittedAt !== null);
    const occupied = new Set(days.map(({ serviceDate }) => missingSessionDate(serviceDate)));
    const plans: MissingSessionPlan[] = [];
    try {
        const date = options.confirmedDate;
        if (date !== undefined) {
            if (!z.iso.date().safeParse(date).success || occupied.has(date) || date > today
                || date < source.startDate || date > source.endDate) return [];
            const allowNext = !calendar.isBusinessDay(date) && options.includeNext === true;
            const between = submitted.length >= 2 && date > missingSessionDate(submitted[0]!.serviceDate)
                && date < missingSessionDate(submitted.at(-1)!.serviceDate);
            if (!between && !(allowNext && (!days.length || date > missingSessionDate(days.at(-1)!.serviceDate)))) return [];
            const plan = planForDate(source, date, calendar, allowNext);
            return plan ? [plan] : [];
        }
        if (submitted.length < 2) return [];
        const start = offsetDate(missingSessionDate(submitted[0]!.serviceDate), 1);
        const end = missingSessionDate(submitted.at(-1)!.serviceDate);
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

function restorePlannedVector(
    source: MissingSessionSource,
    calendar: KrBusinessDayCalendar,
    index: number,
    tail: SavedTail,
    deferred: NonNullable<SavedTail["displaced"]>,
): ServiceRecordPlannedSession[] | null {
    if (!source.planned || tail.sessionIndex !== source.totalSessions) return null;
    const { displaced, ...last } = tail;
    const plan = [...source.planned.slice(0, index - 1), ...source.planned.slice(index), last]
        .map((slot, offset) => ({ ...slot, sessionIndex: offset + 1 }));
    const occupied = new Set<number>();
    for (const day of source.days) {
        const old = day.caseSessionIndex!;
        if (old === index) continue;
        const entry = plan[(old < index ? old : old - 1) - 1]!;
        if (entry.scheduleId !== day.scheduleId || entry.employeeId !== day.employeeId
            || entry.serviceDate !== missingSessionDate(day.serviceDate)) return null;
        occupied.add(entry.sessionIndex);
    }
    try {
        for (let i = index - 1; i < plan.length; i++) {
            const slot = plan[i]!;
            if (occupied.has(slot.sessionIndex)) continue;
            const prior = displaced?.find((entry) => entry.shiftedDate === slot.serviceDate
                && entry.originalDate === slot.originalDate && entry.assignmentId === slot.assignmentId);
            if (prior) slot.serviceDate = prior.serviceDate;
            // A newer submission may now occupy the historical tail's date.
            const previous = plan[i - 1];
            if (previous && previous.serviceDate >= slot.serviceDate) {
                const shiftedDate = calendar.nextBusinessDay(previous.serviceDate);
                deferred.push({ ...slot, shiftedDate });
                slot.serviceDate = shiftedDate;
            }
        }
        return validateServiceRecordScheduleVector(plan, source.totalSessions, calendar, { persisted: true });
    } catch {
        return null;
    }
}

/** The caller verifies creation history and emptiness under the case lock.
 * Delete the blank first, then apply these updates in ascending order. */
export function planMissingSessionRemoval(
    source: MissingSessionSource,
    calendar: KrBusinessDayCalendar,
    dayId: string,
    restoreTail: SavedTail | null,
): MissingSessionPlan | null {
    if (!validRows(source, source.totalSessions)) return null;
    const position = source.days.findIndex(({ id }) => id === dayId);
    const target = source.days[position];
    if (!target || target.locked || target.submittedAt !== null) return null;
    const index = target.caseSessionIndex!;
    const date = missingSessionDate(target.serviceDate);
    const owners = coveringAssignments(source.activeAssignments, date);
    const [assignment] = owners;
    if (owners.length !== 1 || !assignment || assignment.scheduleId !== source.activeScheduleId
        || assignment.employeeId !== target.employeeId || assignment.scheduleId !== target.scheduleId
        || index !== target.sessionIndex) return null;
    const suffix = source.days.slice(position + 1);
    if (suffix.some((day, offset) => day.caseSessionIndex !== index + offset + 1
        || day.scheduleId === null || day.employeeId === null || day.sessionIndex <= 1)) return null;
    const updates = suffix.map((day, offset) => ({
        day, caseSessionIndex: index + offset, sessionIndex: day.sessionIndex - 1,
    }));
    const retained = source.days.filter((day) => day !== target);
    const lastSubmitted = retained.filter(({ locked }) => locked).at(-1)?.caseSessionIndex ?? 0;
    const next = lastSubmitted < index ? lastSubmitted + 1 : lastSubmitted;
    if (!keysAllowChanges(retained, updates, assignment.scheduleId, null, next, source.totalSessions)) return null;
    const deferred: NonNullable<SavedTail["displaced"]> = [];
    const planned = restoreTail ? restorePlannedVector(source, calendar, index, restoreTail, deferred) : null;
    if (!!source.planned !== !!restoreTail || (source.planned && !planned)) return null;
    return {
        serviceDate: date,
        sessionIndex: index,
        assignment,
        updates,
        planned,
        restoreTail: restoreTail && deferred.length ? { ...restoreTail, displaced: deferred } : null,
        moves: updates.map(({ day, caseSessionIndex }) => ({
            serviceDate: missingSessionDate(day.serviceDate), from: day.caseSessionIndex!, to: caseSessionIndex,
        })),
    };
}
