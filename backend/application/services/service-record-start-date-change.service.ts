import { BadRequestException, ConflictException, Injectable, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
    validateServiceRecordScheduleVector,
    type ServiceRecordPlannedSession,
} from "@babyjamjam/shared/utils/service-record-schedule";

import { AgentAutomationRecordStoreService } from "application/agent/agent-automation-record-store.service";
import {
    DATE_EDITABLE_FINALIZED_STATUSES,
    type StartDateChangeDecision,
} from "application/services/service-record-lifecycle.service";
import {
    parsePlannedVector,
    persistReevaluationIntents,
    refreshTokenExpiry,
} from "application/services/service-record-schedule-realignment.service";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import { getServiceRecordFinalizationDueAt } from "domain/constants/service-record-link-message";
import type { ClientEntity } from "domain/entities/client.entity";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";
import { withClientServiceDays } from "domain/utils/client-service-days";

type ServiceDayFlags = Pick<ClientEntity, "allowSaturdayService" | "allowSundayService" | "allowHolidayService">;

interface StartDateChangeParams {
    branchId: string;
    clientId: number;
    decision: StartDateChangeDecision;
    datePolicy: "consecutive" | "slide";
    newStartDate: Date | null;
    actorUserId?: string | null;
    calendar: KrBusinessDayCalendar;
    previousServiceDays: ServiceDayFlags;
    /** Validates the merged schedule periods before they are written. */
    validateCorrectedPeriods?: (periods: readonly CorrectedSchedulePeriod[]) => Promise<void>;
    /** The allocation save validates the corrected schedule and publishes its final membership. */
    allocationSave?: {
        clientPeriod: ServiceDayFlags & { endDate: Date | null };
        beforePeriodWrite: (periods: readonly CorrectedSchedulePeriod[]) => Promise<void>;
        collectReevaluationSchedules: (scheduleIds: ReadonlyArray<number | null>) => void;
    };
}

interface CorrectedSchedulePeriod {
    scheduleId: number;
    startDate: Date;
    endDate: Date;
}

interface OwnerPeriod {
    assignmentId: string | null;
    scheduleId: number | null;
    startDate: string;
    endDate: string;
}

const toDbDate = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const toIsoDate = (date: Date): string => date.toISOString().slice(0, 10);
const DAY_MS = 24 * 60 * 60 * 1000;
/** Moves a timestamp by the whole days its session moved, keeping its time of day. */
const shiftByDays = (value: Date | null, days: number): Date | null =>
    value && days !== 0 ? new Date(value.getTime() + days * DAY_MS) : value;

/** Applies an explicitly confirmed start change under the caller's service-record write locks. */
@Injectable()
export class ServiceRecordStartDateChangeService {
    constructor(
        @Optional() private readonly agentAutomationRecordStore?: AgentAutomationRecordStoreService,
    ) {}

    async applyInTransaction(
        tx: Prisma.TransactionClient,
        params: StartDateChangeParams,
    ): Promise<{ restoreRequiredSessionCount: number | null; restoreByCase?: ReadonlyMap<string, number | null> }> {
        const { branchId, clientId, decision, newStartDate } = params;
        if (!newStartDate) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/startDate", code: "REQUIRED", location: "body",
                detail: "변경할 서비스 시작일을 입력해 주세요.",
            }));
        }
        const records = await tx.service_record_case.findMany({
            where: { branchId, clientId, ...(decision.cases ? { id: { in: decision.cases.map(({ caseId }) => caseId) } } : {}) },
            select: { id: true, status: true, startDate: true, endDate: true, requiredSessionCount: true, plannedSessions: true },
            orderBy: { id: "asc" },
        });
        if (records.length !== (decision.cases?.length ?? 1)) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
        }
        const sharedPeriods = new Map<number, CorrectedSchedulePeriod>();
        const restoreByCase = new Map<string, number | null>();
        let householdEnd: Date | undefined;
        for (const record of records) {
            const selected = decision.cases?.find(({ caseId }) => caseId === record.id);
            const corrected = await this.applyCase(tx, { ...params, newStartDate, decision: { ...decision, ...selected } }, record);
            restoreByCase.set(record.id, record.requiredSessionCount);
            if (corrected.endDate && (!householdEnd || corrected.endDate > householdEnd)) householdEnd = corrected.endDate;
            for (const period of corrected.periods) {
                const prior = sharedPeriods.get(period.scheduleId);
                if (!prior) {
                    sharedPeriods.set(period.scheduleId, period);
                } else {
                    if (period.startDate < prior.startDate) prior.startDate = period.startDate;
                    if (period.endDate > prior.endDate) prior.endDate = period.endDate;
                }
            }
        }
        const periods = [...sharedPeriods.values()];
        await params.validateCorrectedPeriods?.(periods);
        await params.allocationSave?.beforePeriodWrite(periods);
        if (householdEnd) {
            await tx.client.updateMany({ where: { id: clientId, branchId }, data: { endDate: householdEnd } });
        }
        for (const { scheduleId, ...data } of periods) {
            await this.agentAutomationRecordStore?.appendScheduleWriteFence(tx, {
                branchId, clientId, mutationId: randomUUID(), scheduleIds: [scheduleId],
            });
            await tx.employee_schedule.updateMany({ where: { id: scheduleId, branchId, clientId }, data });
        }
        const scheduleIds = periods.map(({ scheduleId }) => scheduleId);
        if (params.allocationSave) {
            params.allocationSave.collectReevaluationSchedules(scheduleIds);
        } else {
            await persistReevaluationIntents(tx, { branchId, clientId, scheduleIds, intentAt: new Date() });
        }
        return {
            restoreRequiredSessionCount: records.length === 1 ? records[0]!.requiredSessionCount : null,
            ...(decision.cases ? { restoreByCase } : {}),
        };
    }

    private async applyCase(
        tx: Prisma.TransactionClient,
        params: StartDateChangeParams & { newStartDate: Date },
        record: {
            id: string; status: string; startDate: Date | null; endDate: Date | null;
            requiredSessionCount: number | null; plannedSessions: Prisma.JsonValue;
        },
    ): Promise<{ endDate: Date | null; periods: CorrectedSchedulePeriod[] }> {
        const { branchId, clientId, decision, newStartDate } = params;
        const client = await tx.client.findFirst({
            where: { id: clientId, branchId },
            select: { allowSaturdayService: true, allowSundayService: true, allowHolidayService: true, endDate: true },
        });
        if (!client) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
        }
        const caseWhere = { branchId, serviceRecordCaseId: record.id };
        const days = await tx.service_record_day.findMany({ where: caseWhere });
        const total = record.requiredSessionCount;
        if (total === null && days.length > 0 && (decision.mode === "RESTART" || decision.mode === "MOVE")) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_DURATION_REQUIRED"));
        }
        const clientPeriod = params.allocationSave?.clientPeriod ?? client;
        const calendar = withClientServiceDays(params.calendar, clientPeriod);
        const start = toIsoDate(newStartDate);
        const restart = decision.mode === "RESTART";
        const finalized = DATE_EDITABLE_FINALIZED_STATUSES.has(record.status);
        const vector = record.plannedSessions === null ? null : parsePlannedVector(record.plannedSessions, total, calendar);
        if (record.plannedSessions !== null && (!vector || total === null)) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE"));
        }

        const trySlide = (oldStart: string) => {
            const oldDatesBySession = new Map(days.map((day) => [
                day.caseSessionIndex ?? day.sessionIndex, toIsoDate(day.serviceDate),
            ]));
            const oldSessionDates = Array.from({ length: total ?? 0 }, (_, index) =>
                oldDatesBySession.get(index + 1) ?? vector?.[index]?.serviceDate);
            const oldCalendar = withClientServiceDays(params.calendar, params.previousServiceDays);
            // 예외로 제공한 날도 기존 달력에서 한 회차의 자리를 차지한다.
            const usedDates = new Set(oldSessionDates.filter((date): date is string => date !== undefined));
            for (const day of days) {
                const index = day.caseSessionIndex ?? day.sessionIndex;
                if (index < 1 || index > (total ?? 0)) usedDates.add(toIsoDate(day.serviceDate));
            }
            const exceptions = [...usedDates].filter((date) => date >= oldStart && !oldCalendar.isBusinessDay(date));
            const slide = (date: string): string => {
                if (date < oldStart) {
                    const shift = toDbDate(start).getTime() - toDbDate(oldStart).getTime();
                    return toIsoDate(new Date(toDbDate(date).getTime() + shift));
                }
                const position = (oldCalendar.countBusinessDays(oldStart, date) ?? 0)
                    + exceptions.filter((exception) => exception <= date).length;
                return calendar.calcEndDateBusinessDays(start, Math.max(position, 1));
            };

            const dates: string[] = [];
            for (const oldDate of oldSessionDates) {
                const previous = dates[dates.length - 1];
                const date = oldDate ? slide(oldDate)
                    : previous ? calendar.nextBusinessDay(previous) : calendar.calcEndDateBusinessDays(start, 1);
                if (!date || (previous && date <= previous)) return null;
                dates.push(date);
            }

            const lastDate = dates[dates.length - 1];
            let caseEnd = lastDate;
            if (lastDate && record.endDate) {
                const slidEnd = slide(toIsoDate(record.endDate));
                if (!slidEnd) return null;
                if (slidEnd > lastDate) caseEnd = slidEnd;
            }
            const originalDates: string[] = [];
            for (const entry of vector ?? []) {
                const originalDate = slide(entry.originalDate);
                if (!originalDate) return null;
                originalDates.push(originalDate);
            }
            const dayDates: string[] = [];
            if (decision.mode === "MOVE") {
                for (const day of days) {
                    const date = slide(toIsoDate(day.serviceDate));
                    if (!date) return null;
                    dayDates.push(date);
                }
            }
            return { dates, caseEnd, originalDates, dayDates };
        };
        const previousStart = record.startDate ?? decision.previousStartDate;
        const slid = !restart && params.datePolicy === "slide" && previousStart
            ? trySlide(toIsoDate(previousStart)) : null;
        const dates = slid?.dates
            ?? Array.from({ length: total ?? 0 }, (_, index) => calendar.calcEndDateBusinessDays(start, index + 1));
        const lastDate = dates[dates.length - 1];
        const caseEnd = slid?.caseEnd ?? lastDate;
        const endDate = caseEnd === undefined ? clientPeriod.endDate : toDbDate(caseEnd);

        const schedules = await tx.employee_schedule.findMany({
            where: { branchId, clientId },
            select: { id: true, replaced: true, terminatedAt: true },
            orderBy: { id: "desc" },
        });
        const assignments = await tx.service_record_assignment.findMany({
            where: caseWhere,
            select: { id: true, scheduleId: true },
        });
        const activeSchedule = schedules.find((schedule) => !schedule.replaced && !schedule.terminatedAt);
        const activeAssignment = assignments.find((assignment) => assignment.scheduleId === activeSchedule?.id);

        let entries: ServiceRecordPlannedSession[] | null = null;
        if (vector && total !== null) {
            const restartOwner = vector.find((entry) => entry.assignmentId === activeAssignment?.id)
                ?? vector[vector.length - 1]!;
            entries = validateServiceRecordScheduleVector(vector.map((entry, index) => {
                const date = dates[entry.sessionIndex - 1]!;
                return {
                    ...(restart ? restartOwner : entry),
                    sessionIndex: entry.sessionIndex,
                    serviceDate: date,
                    originalDate: slid?.originalDates[index] ?? date,
                };
            }), total, calendar, { persisted: true });
        }
        const periods = new Map<string, OwnerPeriod>();
        const addDate = (assignmentId: string | null, scheduleId: number | null, date: string): void => {
            if (!assignmentId && scheduleId === null) return;
            const ownerEnd = date === lastDate ? caseEnd ?? date : date;
            const key = assignmentId ?? `schedule:${scheduleId}`;
            const period = periods.get(key);
            if (period) {
                period.startDate = date < period.startDate ? date : period.startDate;
                period.endDate = ownerEnd > period.endDate ? ownerEnd : period.endDate;
            } else {
                periods.set(key, { assignmentId, scheduleId, startDate: date, endDate: ownerEnd });
            }
        };
        if (!restart) {
            if (entries) {
                for (const entry of entries) addDate(entry.assignmentId, entry.scheduleId, entry.serviceDate);
            } else {
                const scheduleBySession = new Map(days.map((day) => [
                    day.caseSessionIndex ?? day.sessionIndex, day.scheduleId,
                ]));
                for (const [index, date] of dates.entries()) {
                    // 기록된 회차의 소유자는 유지하고, 미작성 회차는 현재 활성 일정에 배정한다.
                    const scheduleId = scheduleBySession.get(index + 1) ?? activeSchedule?.id;
                    if (scheduleId === undefined) continue;
                    const assignment = assignments.find((candidate) => candidate.scheduleId === scheduleId);
                    addDate(assignment?.id ?? null, scheduleId, date);
                }
            }
        }
        if (periods.size === 0 && activeSchedule && dates.length > 0) {
            addDate(activeAssignment?.id ?? null, activeSchedule.id, dates[0]!);
            addDate(activeAssignment?.id ?? null, activeSchedule.id, dates[dates.length - 1]!);
        }
        if (days.length > 0) {
            const batchId = randomUUID();
            await tx.service_record_day_archive.createMany({
                data: days.map((day) => ({
                    ...caseWhere,
                    clientId,
                    batchId,
                    reason: decision.mode,
                    originalDayId: day.id,
                    caseSessionIndex: day.caseSessionIndex,
                    serviceDate: day.serviceDate,
                    previousStartDate: decision.previousStartDate,
                    newStartDate,
                    archivedByUserId: params.actorUserId ?? null,
                    // JSON round-trip preserves every scalar/JSON field and serializes Date values as ISO strings.
                    payload: JSON.parse(JSON.stringify(day)) as Prisma.InputJsonValue,
                })),
            });
        }

        if (restart) {
            await tx.service_record_day.deleteMany({ where: caseWhere });
        } else if (decision.mode === "MOVE") {
            // A finalized session keeps its signature and submission on the day it was done,
            // so those times move with it. The archive above keeps the times before the move.
            for (const [index, day] of days.entries()) {
                const date = slid ? slid.dayDates[index] : dates[(day.caseSessionIndex ?? day.sessionIndex) - 1];
                if (!date) continue;
                const previousDate = toIsoDate(day.serviceDate);
                const newDate = toDbDate(date);
                const movedDays = (newDate.getTime() - toDbDate(previousDate).getTime()) / DAY_MS;
                await tx.service_record_day.updateMany({
                    where: { ...caseWhere, id: day.id },
                    data: {
                        serviceDate: newDate,
                        ...(movedDays !== 0 ? { periodMismatchKeptAt: null } : {}),
                        ...(finalized && movedDays !== 0 ? {
                            clientSignedAt: shiftByDays(day.clientSignedAt, movedDays),
                            submittedAt: shiftByDays(day.submittedAt, movedDays),
                        } : {}),
                    },
                });
            }
        }

        await tx.service_record_case.update({
            where: { id: record.id, branchId },
            data: {
                startDate: newStartDate,
                endDate,
                ...(!restart && finalized ? {
                    finalizationDueAt: endDate ? getServiceRecordFinalizationDueAt(endDate) : null,
                } : {}),
                ...(entries ? { plannedSessions: entries as unknown as Prisma.InputJsonValue } : {}),
                version: { increment: 1 },
            },
        });
        for (const { assignmentId, startDate, endDate } of periods.values()) {
            if (assignmentId) {
                await tx.service_record_assignment.updateMany({
                    where: { ...caseWhere, id: assignmentId },
                    data: { startDate: toDbDate(startDate), endDate: toDbDate(endDate) },
                });
            }
        }
        if (endDate) await refreshTokenExpiry(tx, branchId, record.id, endDate);
        return {
            endDate: dates.length > 0 ? endDate : null,
            periods: [...periods.values()].flatMap(({ scheduleId, startDate, endDate }) =>
                scheduleId === null ? [] : [{ scheduleId, startDate: toDbDate(startDate), endDate: toDbDate(endDate) }]),
        };
    }
}
