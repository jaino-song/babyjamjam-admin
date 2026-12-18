import type { ClientEndDateChangeDecision } from "@babyjamjam/shared/types/service-record";
import type { StartDateChangeMode } from "@babyjamjam/shared/types/start-date-change";
import { ConflictException, Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { ClientEndDateChangeClassification } from "application/policies/client-end-date-change.policy";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import {
    SERVICE_RECORD_EDIT_REPOSITORY,
    type IServiceRecordEditRepository,
} from "domain/repositories/service-record-edit.repository.interface";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";

import { ClientEndDateChangeService } from "./client-end-date-change.service";
import type { StartDateChangeDecision } from "./service-record-lifecycle.service";
import { parsePlannedVector } from "./service-record-schedule-realignment.service";

interface ServiceDayFlags {
    allowSaturdayService?: boolean | null;
    allowSundayService?: boolean | null;
    allowHolidayService?: boolean | null;
}

export interface EndDateChangeInput {
    branchId: string;
    clientId: number;
    currentClient: ServiceDayFlags & { startDate: Date | null; endDate: Date | null; duration: number | null };
    requested: {
        startDate?: Date | null;
        endDate?: Date | null;
        duration?: number | null;
        allowSaturdayService?: boolean;
        allowSundayService?: boolean;
        allowHolidayService?: boolean;
        startDateChangeMode?: StartDateChangeMode;
        hasAllocationInput: boolean;
    };
    calendar: KrBusinessDayCalendar;
}

interface ResolveEndDateChangeInput extends EndDateChangeInput {
    decision: ClientEndDateChangeDecision;
}

interface ResolvedEndDateChange {
    kind: ClientEndDateChangeDecision["kind"];
    startDate: Date | null;
    startDateChangeDecision: StartDateChangeDecision | null;
    sessionCounts: ReadonlyMap<string, number>;
    classification: ClientEndDateChangeClassification;
}

const serviceDayFlags = ["allowSaturdayService", "allowSundayService", "allowHolidayService"] as const;
const toDbDate = (date: string): Date => new Date(`${date}T00:00:00.000Z`);

function staleDecision(): ConflictException {
    return new ConflictException(codeOnlyProblemBody("CLIENT_END_DATE_CHANGE_STALE"));
}

function endDateOnlyTarget({ currentClient, requested }: Pick<EndDateChangeInput, "currentClient" | "requested">): Date | null {
    const { startDate, endDate, duration, hasAllocationInput } = requested;
    if (
        !endDate || endDate.getTime() === currentClient.endDate?.getTime()
        || (startDate !== undefined && startDate?.getTime() !== currentClient.startDate?.getTime())
        || (duration !== undefined && duration !== currentClient.duration)
        || serviceDayFlags.some((flag) => requested[flag] !== undefined && requested[flag] !== (currentClient[flag] ?? false))
        || hasAllocationInput
    ) return null;
    return endDate;
}

export function isEndDateOnlyChange(input: Pick<EndDateChangeInput, "currentClient" | "requested">): boolean {
    return endDateOnlyTarget(input) !== null;
}

@Injectable()
export class ServiceRecordEndDateChangeService {
    constructor(
        private readonly endDateChange: ClientEndDateChangeService,
        @Inject(SERVICE_RECORD_EDIT_REPOSITORY) private readonly repository: IServiceRecordEditRepository,
    ) {}

    private classifyInTransaction(
        tx: Prisma.TransactionClient,
        { branchId, clientId, calendar }: EndDateChangeInput,
        endDate: Date,
    ) {
        return this.endDateChange.classify(
            tx,
            (caseId) => this.repository.loadSourceInTransaction(tx, branchId, { clientId, caseId }),
            { branchId, clientId, endDate: endDate.toISOString().slice(0, 10), calendar },
        );
    }

    async requiresDecisionInTransaction(tx: Prisma.TransactionClient, input: EndDateChangeInput): Promise<boolean> {
        const endDate = endDateOnlyTarget(input);
        if (!endDate) return false;

        const { classification, finalizedCases } = await this.classifyInTransaction(tx, input, endDate);
        const requestedEnd = endDate.toISOString().slice(0, 10);
        if (classification.refusalCode === "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION"
            && finalizedCases.some(({ sessionDates }) => sessionDates.some((date) => date > requestedEnd))) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION"));
        }
        return classification.kind !== "NONE";
    }

    async resolveInTransaction(
        tx: Prisma.TransactionClient,
        input: ResolveEndDateChangeInput,
    ): Promise<ResolvedEndDateChange> {
        // A confirmed end-date save must not also apply a requested start-date move or restart.
        if (input.requested.startDateChangeMode !== undefined) throw staleDecision();
        const endDate = endDateOnlyTarget(input);
        if (!endDate) throw staleDecision();

        const { currentClient, decision } = input;
        const { classification, cases } = await this.classifyInTransaction(tx, input, endDate);
        const { kind, decisionKey, sessionCount, slide, trim } = classification;
        if (kind !== decision.kind || decisionKey !== decision.decisionKey) throw staleDecision();
        if (kind === "TRIM") {
            if (!trim) throw staleDecision();
            const sessionCounts = new Map(trim.map(({ caseId, after }) => [caseId, after]));
            return { kind, startDate: null, startDateChangeDecision: null, sessionCounts, classification };
        }
        if (sessionCount === null) throw staleDecision();

        const sessionCounts = new Map(cases.map(({ source }) => [source.caseId, sessionCount]));
        if (kind === "EXTEND") {
            return { kind, startDate: null, startDateChangeDecision: null, sessionCounts, classification };
        }
        if (!slide) throw staleDecision();

        const sources = new Map(cases.map(({ source }) => [source.caseId, source]));
        const slideCases = slide.cases.map(({ caseId }) => {
            const source = sources.get(caseId);
            if (!source) throw staleDecision();
            return {
                caseId,
                previousStartDate: source.startDate ? toDbDate(source.startDate) : currentClient.startDate,
                recordedSessionCount: source.sessions.length,
            };
        });
        const recordedSessionCount = slideCases.reduce((sum, entry) => sum + entry.recordedSessionCount, 0);
        return {
            kind,
            startDate: toDbDate(slide.startDate),
            startDateChangeDecision: slideCases.length === 0 ? null : {
                mode: recordedSessionCount > 0 ? "MOVE" : "CONFIRM_STARTED",
                previousStartDate: currentClient.startDate,
                recordedSessionCount,
                cases: slideCases,
            },
            sessionCounts,
            classification,
        };
    }

    async applyTrimInTransaction(tx: Prisma.TransactionClient, {
        branchId, clientId, trim, actorUserId, calendar, endDate, previousEndDate,
    }: {
        branchId: string;
        clientId: number;
        trim: NonNullable<ClientEndDateChangeClassification["trim"]>;
        actorUserId?: string | null;
        calendar: KrBusinessDayCalendar;
        endDate: string;
        previousEndDate: string | null;
    }): Promise<void> {
        for (const { caseId, before, after, removedSessionIndexes } of trim) {
            if (removedSessionIndexes.length === 0) continue;
            const where = { id: caseId, branchId, clientId };
            const record = await tx.service_record_case.findFirst({
                where,
                select: {
                    status: true, currentRevisionId: true, currentUsableRevisionId: true, currentUsableDocumentVersion: true,
                    requiredSessionCount: true, startDate: true, plannedSessions: true,
                },
            });
            if (!record || record.status === "MIGRATION_REVIEW_REQUIRED"
                || record.currentUsableRevisionId !== null
                || record.currentUsableDocumentVersion !== null || record.requiredSessionCount !== before) {
                throw staleDecision();
            }
            let revisionActor: { expectedRevisionId: string; actorUserId: string } | undefined;
            if (record.currentRevisionId !== null) {
                if (!actorUserId) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                revisionActor = { expectedRevisionId: record.currentRevisionId, actorUserId };
            }

            const dayWhere = { branchId, serviceRecordCaseId: caseId };
            const days = await tx.service_record_day.findMany({ where: dayWhere });
            const daysAboveCount = days.filter(({ caseSessionIndex, sessionIndex }) => (caseSessionIndex ?? sessionIndex) > after);
            if (daysAboveCount.some(({ locked }) => locked)) throw staleDecision();
            if (daysAboveCount.length > 0) {
                const batchId = randomUUID();
                await tx.service_record_day_archive.createMany({
                    data: daysAboveCount.map((day) => ({
                        ...dayWhere,
                        clientId,
                        batchId,
                        reason: "END_DATE_TRIM",
                        originalDayId: day.id,
                        caseSessionIndex: day.caseSessionIndex,
                        serviceDate: day.serviceDate,
                        previousStartDate: record.startDate,
                        newStartDate: record.startDate ?? day.serviceDate,
                        archivedByUserId: actorUserId ?? null,
                        payload: JSON.parse(JSON.stringify(day)) as Prisma.InputJsonValue,
                    })),
                });
                await tx.service_record_day.deleteMany({
                    where: { ...dayWhere, locked: false, id: { in: daysAboveCount.map(({ id }) => id) } },
                });
            }

            let plannedSessions: Prisma.InputJsonValue | undefined;
            if (record.plannedSessions !== null) {
                const vector = parsePlannedVector(record.plannedSessions, before, calendar);
                if (!vector) throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE"));
                plannedSessions = vector.filter(({ sessionIndex }) => sessionIndex <= after) as unknown as Prisma.InputJsonValue;
            }
            let currentRevisionId: string | undefined;
            if (revisionActor) {
                const result = await this.repository.appendEndDateTrimRevisionInTransaction(tx, {
                    branchId, clientId, serviceRecordCaseId: caseId, requiredSessionCount: after, ...revisionActor,
                    endDate, previousEndDate,
                });
                if (result.status === "blocked") throw staleDecision();
                if (result.status === "unreadable") throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                currentRevisionId = result.revisionId;
            }
            await tx.service_record_case.update({
                where,
                data: {
                    requiredSessionCount: after,
                    ...(plannedSessions === undefined ? {} : { plannedSessions }),
                    ...(currentRevisionId === undefined ? {} : { currentRevisionId }),
                    version: { increment: 1 },
                },
            });
        }
    }
}
