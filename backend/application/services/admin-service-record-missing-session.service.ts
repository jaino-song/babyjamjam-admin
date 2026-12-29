import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
    eligibleMissingSessionPlans,
    missingSessionDate,
    readInsertionDetails,
    type MissingSessionAssignment,
} from "application/policies/service-record-missing-session.policy";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import { withClientServiceDays } from "domain/utils/client-service-days";
import { successfulMissingSessionAuditScope } from "domain/repositories/service-record-insertion-audit";
import {
    AdminServiceRecordMissingSessionRepository,
    type MissingSessionScope,
    type MissingSessionState,
} from "infrastructure/database/repositories/admin-service-record-missing-session.repository";
import type {
    AdminMissingSessionOptions,
    AdminMissingSessionRequestDto,
    AdminMissingSessionResult,
} from "interface/dto/admin-service-record-missing-session.dto";
import { AdminAuditEventWriter, type AdminAuditActor } from "./admin-audit-event.service";
import { HolidayCalendarService } from "./holiday-calendar.service";
import { ServiceRecordCaseEventBus } from "./service-record-case-event-bus.service";
import {
    IMMUTABLE_FINALIZATION_STATUSES, SERVICE_RECORD_CASE_STATUS, ServiceRecordLifecycleService,
} from "./service-record-lifecycle.service";
import { hasAuthoritativeServiceRecordCount, servicePeriodSessionCount } from "./service-record-period-mismatch.service";
import { parsePlannedVector } from "./service-record-schedule-realignment.service";

function conflict(): ConflictException {
    return new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
}

function validateClientId(clientId: number): void {
    if (!Number.isInteger(clientId) || clientId < 1 || clientId > 2_147_483_647) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/clientId", code: "INVALID_VALUE", detail: "올바른 고객 번호가 필요합니다.", location: "path",
        }));
    }
}

function activeAssignments(scope: MissingSessionScope, state: MissingSessionState): MissingSessionAssignment[] | null {
    const { assignments, babyId, days } = state.record;
    if (assignments.some(({ branchId, schedule, employee }) => branchId !== scope.branchId
        || (schedule && (schedule.branchId !== scope.branchId || schedule.clientId !== scope.clientId))
        || (employee && employee.branchId !== scope.branchId))) return null;
    const result: MissingSessionAssignment[] = [];
    for (const assignment of assignments) {
        const { schedule, employee } = assignment;
        if (!schedule || schedule.replaced || schedule.terminatedAt) continue;
        const owners = state.babyOwners.filter(({ scheduleId }) => scheduleId === schedule.id);
        const owner = owners[0];
        if (!employee || employee.deletedAt !== null || (babyId
            ? owners.length !== 1 || !owner || owner.endedAt !== null || !owner.teamSlot.active
                || owner.version < 1 || owner.employeeId !== employee.id
            : state.hasActiveBabies || schedule.primaryEmployeeId !== employee.id)) return null;
        result.push({
            id: assignment.id,
            scheduleId: schedule.id,
            employeeId: employee.id,
            employeeName: employee.name,
            startDate: missingSessionDate(assignment.startDate > schedule.startDate ? assignment.startDate : schedule.startDate),
            endDate: missingSessionDate(assignment.endDate < schedule.endDate ? assignment.endDate : schedule.endDate),
            provenanceVersion: owner ? String(owner.version) : assignment.updatedAt.toISOString(),
        });
    }
    if (state.babyOwners.some(({ scheduleId }) => !assignments.some((assignment) => assignment.scheduleId === scheduleId))) return null;
    const assignedEmployees = new Map(assignments.map(({ scheduleId, employeeId }) => [scheduleId, employeeId]));
    if (days.some(({ scheduleId, employeeId }) => scheduleId === null || employeeId === null
        || assignedEmployees.get(scheduleId) !== employeeId)) return null;
    return result;
}

@Injectable()
export class AdminServiceRecordMissingSessionService {
    private readonly logger = new Logger(AdminServiceRecordMissingSessionService.name);

    constructor(
        private readonly repository: AdminServiceRecordMissingSessionRepository,
        private readonly holidayCalendar: HolidayCalendarService,
        private readonly lifecycle: ServiceRecordLifecycleService,
        private readonly audit: AdminAuditEventWriter,
        private readonly caseEventBus: ServiceRecordCaseEventBus,
    ) {}

    async getOptions(scope: MissingSessionScope): Promise<AdminMissingSessionOptions> {
        validateClientId(scope.clientId);
        return this.repository.withCase(scope, false, async (_tx, state) => {
            const { record, events } = state;
            const { plans, totalSessions } = this.calculate(scope, state);
            const actors = new Map(state.actors.map(({ id, name }) => [id, name]));
            return {
                caseId: scope.caseId,
                expectedVersion: record.version,
                eligibleDates: plans.map(({ serviceDate }) => serviceDate),
                sessions: record.days.map(({ caseSessionIndex, sessionIndex, serviceDate, locked }) => ({
                    sessionIndex: caseSessionIndex ?? sessionIndex, serviceDate: missingSessionDate(serviceDate), locked,
                })),
                totalSessions,
                history: events.flatMap((event) => {
                    const detail = readInsertionDetails(event);
                    return detail ? [{
                        id: event.id,
                        createdAt: event.createdAt.toISOString(),
                        actorName: event.actorUserId ? actors.get(event.actorUserId) ?? null : null,
                        ...detail,
                    }] : [];
                }),
            };
        });
    }

    async previewOrConfirm(
        scope: MissingSessionScope,
        dto: AdminMissingSessionRequestDto,
        actor: AdminAuditActor,
    ): Promise<AdminMissingSessionResult> {
        validateClientId(scope.clientId);
        const work = await this.repository.withCase(scope, dto.confirm, async (tx, state) => {
            const { record, events, latestRevision } = state;
            if (dto.expectedVersion !== record.version) throw conflict();
            const { plans, calendar, planCalendarVersion } = this.calculate(scope, state);
            const plan = plans.find(({ serviceDate }) => serviceDate === dto.serviceDate);
            if (!plan) throw conflict();
            const fingerprint = createHash("sha256").update(JSON.stringify({
                scope, record, client: state.client, owners: state.babyOwners,
                planCalendarVersion, currentSchedule: state.currentSchedule, insertionCount: events.length, plan,
                revisionNumber: latestRevision?.revisionNumber ?? 0,
            })).digest("hex");
            const { serviceDate, sessionIndex, moves } = plan;
            const result = { caseId: scope.caseId, serviceDate, sessionIndex, moves, fingerprint };
            if (!dto.confirm) return { result };
            if (dto.fingerprint !== fingerprint) throw conflict();

            await this.repository.writeDaysAndPlan(tx, scope, plan, record.formVersion);
            const updated = await this.lifecycle.recompute(scope.caseId, tx, calendar);
            if (updated.version !== record.version + 1) throw conflict();
            const createdAt = new Date(Math.max(
                Date.now(),
                (events[0]?.createdAt.getTime() ?? 0) + 1,
                (latestRevision?.confirmedAt.getTime() ?? 0) + 1,
            ));
            await this.audit.appendInTransaction(tx, {
                ...successfulMissingSessionAuditScope(scope.branchId, scope.caseId),
                actor,
                before: { revisionNumber: latestRevision?.revisionNumber ?? 0 },
                after: { serviceDate, sessionIndex, moves },
                createdAt,
            });
            return { result, caseVersion: updated.version };
        }).catch((error: unknown) => {
            if (error instanceof ConflictException) throw conflict();
            if (error instanceof Prisma.PrismaClientKnownRequestError
                && (["P2002", "P2025", "P2034"].includes(error.code)
                    || (error.code === "P2010" && error.meta?.["code"] === "55P03"))) throw conflict();
            throw error;
        });

        if (work.caseVersion !== undefined) {
            try {
                this.caseEventBus.emit({ ...scope, caseVersion: work.caseVersion });
            } catch {
                this.logger.warn(`Missing-session invalidation failed for case ${scope.caseId}`);
            }
        }
        return work.result;
    }

    private calculate(scope: MissingSessionScope, state: MissingSessionState) {
        const { record, client } = state;
        const calendar = this.holidayCalendar.fromReadData(state.calendarData);
        const clientCalendar = withClientServiceDays(calendar, client);
        const totalSessions = servicePeriodSessionCount(record.startDate, record.endDate, record.requiredSessionCount,
            clientCalendar, hasAuthoritativeServiceRecordCount(record));
        const base = { calendar, totalSessions, planCalendarVersion: clientCalendar.version };
        if (state.closed || state.competingChange || client.serviceStatus === "terminated"
            || record.completedAt || record.finalizationStartedAt || record.finalizedAt || record.documentsCompletedAt
            || record.currentUsableRevisionId || record.currentUsableDocumentVersion !== null
            || IMMUTABLE_FINALIZATION_STATUSES.has(record.status)
            || record.status === SERVICE_RECORD_CASE_STATUS.TERMINATED_REVIEW_REQUIRED
            || record.status === SERVICE_RECORD_CASE_STATUS.MIGRATION_REVIEW_REQUIRED
            || !record.startDate || !record.endDate || !state.currentSchedule) return { ...base, plans: [] };

        const assignments = activeAssignments(scope, state);
        if (!assignments) return { ...base, plans: [] };
        const planned = record.plannedSessions === null ? null
            : parsePlannedVector(record.plannedSessions, totalSessions, clientCalendar);
        if (record.plannedSessions !== null && !planned) return { ...base, plans: [] };
        const byAssignmentId = new Map(record.assignments.map((assignment) => [assignment.id, assignment]));
        if (planned?.some((entry) => {
            const owner = byAssignmentId.get(entry.assignmentId);
            return !owner || owner.scheduleId !== entry.scheduleId || owner.employeeId !== entry.employeeId;
        })) return { ...base, plans: [] };

        const today = missingSessionDate(new Date(Date.now() + 9 * 60 * 60 * 1000));
        const plans = eligibleMissingSessionPlans({
            branchId: scope.branchId,
            startDate: missingSessionDate(record.startDate),
            endDate: missingSessionDate(record.endDate),
            totalSessions,
            activeScheduleId: state.currentSchedule.id,
            days: record.days,
            activeAssignments: assignments,
            planned,
        }, clientCalendar, today);
        return { ...base, plans };
    }
}
