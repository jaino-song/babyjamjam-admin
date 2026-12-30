import { randomUUID } from "node:crypto";
import { Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type service_record_day } from "@prisma/client";
import type { MissingSessionPlan } from "application/policies/service-record-missing-session.policy";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { resolveAdminServiceRecordTarget } from "application/services/admin-service-record-target";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";
import { successfulMissingSessionAuditScope } from "domain/repositories/service-record-insertion-audit";
import { PrismaService } from "infrastructure/database/prisma.service";
import { readClientRecordCompletionLatch } from "infrastructure/database/utils/client-service-record-completion-latch";
import { readHolidayCalendarRows } from "./sb.holiday-calendar.repository";
import { clientDateChangeDocumentsBlockTrim } from "./service-record-edit.repository";

export interface MissingSessionScope {
    branchId: string;
    clientId: number;
    caseId: string;
}

const calendarRevisionQuery = { where: { id: 1 }, select: { revision: true } } as const;

@Injectable()
export class AdminServiceRecordMissingSessionRepository {
    constructor(private readonly prisma: PrismaService) {}

    async withCase<T>(
        scope: MissingSessionScope,
        forWrite: boolean,
        operation: (tx: Prisma.TransactionClient, state: MissingSessionState) => Promise<T>,
    ): Promise<T> {
        return this.prisma.$transaction(async (tx) => {
            // Scope before locking, so a foreign case ID cannot contend on a
            // client's rows. Re-read ownership after waiting for write locks.
            const target = await resolveAdminServiceRecordTarget(tx, scope, "read");
            if (forWrite) await lockServiceRecordWriteSet(tx, scope);
            const state = await this.readState(tx, scope, target?.kind === "retired", forWrite);
            return operation(tx, state);
        }, {
            isolationLevel: forWrite ? Prisma.TransactionIsolationLevel.ReadCommitted : Prisma.TransactionIsolationLevel.RepeatableRead,
        });
    }

    async readAuditEvents(branchId: string, caseId: string, db: Prisma.TransactionClient = this.prisma) {
        return db.admin_audit_event.findMany({
            where: successfulMissingSessionAuditScope(branchId, caseId),
            select: { id: true, createdAt: true, actorUserId: true, beforePayload: true, afterPayload: true },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
    }

    async writeDaysAndPlan(
        tx: Prisma.TransactionClient,
        scope: MissingSessionScope,
        plan: MissingSessionPlan,
        formVersion: number,
        removal?: { day: service_record_day; startDate: Date | null },
    ): Promise<string> {
        const dayScope = { branchId: scope.branchId, serviceRecordCaseId: scope.caseId };
        // Release the key before moving later rows down in ascending order.
        if (removal) {
            const { day, startDate } = removal;
            await tx.service_record_day_archive.create({
                data: {
                    ...dayScope, clientId: scope.clientId, batchId: randomUUID(), reason: "caregiver_delete",
                    originalDayId: day.id, serviceDate: day.serviceDate, caseSessionIndex: day.caseSessionIndex,
                    previousStartDate: startDate, newStartDate: startDate ?? day.serviceDate,
                    payload: JSON.parse(JSON.stringify(day)) as Prisma.InputJsonValue,
                },
            });
            await tx.service_record_day.delete({
                where: { ...dayScope, id: day.id, locked: false, submittedAt: null, clientSignature: null },
            });
        }
        for (const update of plan.updates) {
            await tx.service_record_day.update({
                where: { id: update.day.id, ...dayScope },
                data: { caseSessionIndex: update.caseSessionIndex, sessionIndex: update.sessionIndex },
            });
        }
        const day = removal?.day ?? await tx.service_record_day.create({
            select: { id: true },
            data: {
                ...dayScope,
                scheduleId: plan.assignment.scheduleId,
                employeeId: plan.assignment.employeeId,
                employeeNameSnapshot: plan.assignment.employeeName,
                formVersion,
                caseSessionIndex: plan.sessionIndex,
                sessionIndex: plan.sessionIndex,
                serviceDate: new Date(plan.serviceDate),
            },
        });
        if (plan.planned) {
            await tx.service_record_case.update({
                where: { id: scope.caseId, branchId: scope.branchId, clientId: scope.clientId },
                data: { plannedSessions: plan.planned as unknown as Prisma.InputJsonValue },
            });
        }
        return day.id;
    }

    // Count out-of-scope child rows to reject their occupied keys without
    // reading their content.
    async readState(tx: Prisma.TransactionClient, scope: MissingSessionScope, retired: boolean, forWrite: boolean) {
        const { branchId, clientId, caseId } = scope;
        const childScope = { branchId, serviceRecordCaseId: caseId };
        const client = await tx.client.findFirst({
            where: { id: clientId, branchId, deletedAt: null },
            select: {
                serviceStatus: true, allowSaturdayService: true, allowSundayService: true, allowHolidayService: true,
            },
        });
        const record = await tx.service_record_case.findFirst({
            where: { id: caseId, branchId, clientId },
            select: {
                version: true, babyId: true, baby: { select: { active: true } },
                status: true, startDate: true, endDate: true, requiredSessionCount: true,
                formVersion: true, plannedSessions: true, completedAt: true, finalizationStartedAt: true,
                finalizedAt: true, documentsCompletedAt: true, currentRevisionId: true,
                currentUsableRevisionId: true, currentUsableDocumentVersion: true,
                _count: { select: {
                    days: { where: { branchId: { not: branchId } } },
                    assignments: { where: { branchId: { not: branchId } } },
                } },
                days: { where: { branchId }, orderBy: [{ caseSessionIndex: "asc" }, { id: "asc" }] },
                assignments: {
                    where: { branchId },
                    orderBy: { id: "asc" },
                    include: {
                        schedule: { select: {
                            id: true, clientId: true, branchId: true, incarnationId: true, startDate: true,
                            endDate: true, replaced: true, terminatedAt: true, primaryEmployeeId: true,
                            secondaryEmployeeId: true,
                        } },
                        employee: { select: { id: true, branchId: true, name: true, deletedAt: true } },
                    },
                },
            },
        });
        if (!client || !record) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        const [babyOwners, drafts, pendingScheduleChange, docs, snapshot, latch, events, latestRevision,
            activeBaby, currentSchedule, revisionDocumentsBlock] = await Promise.all([
            record.babyId ? tx.service_record_baby_assignment.findMany({
                where: { branchId, clientId, babyId: record.babyId, activeOwner: true },
                orderBy: { id: "asc" },
                include: { teamSlot: { select: { active: true } } },
            }) : [],
            tx.service_record_edit_draft.findFirst({
                where: { ...childScope, status: "ACTIVE" }, select: { id: true },
            }),
            tx.schedule_change_request.findFirst({
                where: { branchId, clientId, status: "pending" }, select: { id: true },
            }),
            tx.eformsign_doc.findFirst({
                where: { branchId, OR: [
                    { serviceRecordCaseId: caseId },
                    { serviceRecordCaseId: null, documentKind: EFORMSIGN_DOCUMENT_KIND.SERVICE_RECORD_SNAPSHOT,
                        employeeScheduleId: { in: record.assignments.flatMap(({ scheduleId }) => scheduleId === null ? [] : [scheduleId]) } },
                ] },
                select: { id: true },
            }),
            tx.service_record_snapshot_chunk.findFirst({ where: childScope, select: { id: true } }),
            readClientRecordCompletionLatch(tx, { branchId, clientId }),
            this.readAuditEvents(branchId, caseId, tx),
            tx.service_record_revision.findFirst({
                where: childScope, orderBy: { revisionNumber: "desc" }, select: { revisionNumber: true, confirmedAt: true },
            }),
            record.babyId ? null : tx.client_baby.findFirst({
                where: { branchId, clientId, active: true }, select: { id: true },
            }),
            tx.employee_schedule.findFirst({
                where: { branchId, clientId, replaced: false, terminatedAt: null },
                orderBy: { id: "desc" }, select: { id: true, incarnationId: true },
            }),
            clientDateChangeDocumentsBlockTrim(tx, scope, { id: caseId, ...record }),
        ]);
        const actorIds = events.flatMap(({ actorUserId }) => actorUserId ? [actorUserId] : []);
        const actors = actorIds.length ? await tx.user.findMany({
            where: { id: { in: actorIds } }, select: { id: true, name: true },
        }) : [];

        // Holiday writers update the global revision in the same transaction
        // as their edits. NOWAIT avoids a wait edge after the service locks.
        const revision = forWrite
            ? (await tx.$queryRaw<Array<{ revision: bigint }>>(Prisma.sql`
                SELECT revision FROM "holiday_calendar_revision" WHERE id = 1 FOR SHARE NOWAIT
            `))[0]
            : await tx.holiday_calendar_revision.findUnique(calendarRevisionQuery);
        const calendarData = { ...await readHolidayCalendarRows(tx, branchId), revision: Number(revision?.revision ?? 0n) };
        return {
            record, client, babyOwners, events, actors, calendarData, latestRevision, currentSchedule,
            hasActiveBabies: Boolean(activeBaby),
            competingChange: Boolean(drafts || pendingScheduleChange),
            closed: retired || Boolean(record.babyId && !record.baby?.active)
                || Boolean(record._count.days || record._count.assignments || latch || docs || snapshot || revisionDocumentsBlock),
        };
    }
}

export type MissingSessionState = Awaited<ReturnType<AdminServiceRecordMissingSessionRepository["readState"]>>;
export type MissingSessionAuditRow = Awaited<ReturnType<AdminServiceRecordMissingSessionRepository["readAuditEvents"]>>[number];
