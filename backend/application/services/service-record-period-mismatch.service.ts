import { enqueueContractEndDateSync } from "infrastructure/database/utils/enqueue-contract-end-date-sync";
import { resolveAdminServiceRecordTarget } from "./admin-service-record-target";
import { resolveServiceRecordCaseTarget } from "./service-record-case-target";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma, type service_record_case, type service_record_day } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { AgentAutomationRecordStoreService } from "application/agent/agent-automation-record-store.service";
import { assertNoActiveEmployeeScheduleOverlap } from "application/policies/employee-schedule-invariants.policy";
import { resolveServiceRecordScheduleProjection } from "application/policies/service-record-edit-preview.policy";
import { readClientRecordCompletionLatch } from "infrastructure/database/utils/client-service-record-completion-latch";
import { lockMessageAutomationBranch } from "./message-automation-branch-lock.service";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import { getServiceRecordFinalizationDueAt } from "domain/constants/service-record-link-message";
import { SERVICE_RECORD_EDIT_REPOSITORY, type IServiceRecordEditRepository } from "domain/repositories/service-record-edit.repository.interface";
import { type KrBusinessDayCalendar, UnsupportedKoreanHolidayYearError } from "domain/utils/business-days";
import { withClientServiceDays } from "domain/utils/client-service-days";
import { serviceRecordSessionCount } from "domain/utils/service-record-session-count";
import { loadClientServiceStatus } from "infrastructure/database/utils/client-record-completion.loader";
import { readClientCaseSessionCounts, reconcileClientSessionCut } from "./client-session-cut";
import {
    DATE_EDITABLE_FINALIZED_STATUSES,
    IMMUTABLE_FINALIZATION_STATUSES,
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "./service-record-lifecycle.service";
import { parsePlannedVector, persistReevaluationIntents, refreshTokenExpiry } from "./service-record-schedule-realignment.service";

export const PERIOD_MISMATCH_FIT_TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 20_000 } as const;

const isoDate = (date: Date | null | undefined): string | null => date ? date.toISOString().slice(0, 10) : null;
const offset = (date: Date, days: number): string => {
    const copy = new Date(date);
    copy.setUTCDate(copy.getUTCDate() + days);
    return isoDate(copy)!;
};
export { offset as offsetServiceRecordDate };

interface PeriodParams {
    branchId: string;
    clientId: number;
    caseId?: string;
    calendar: KrBusinessDayCalendar;
}

type PeriodActor = "admin" | "provider";

interface PeriodFitResult {
    startDate: string | null;
    endDate: string | null;
    changed: boolean;
    scheduleIds: number[];
    clientLatched?: true;
}

type PeriodFitDay = Pick<service_record_day, "locked" | "caseSessionIndex" | "sessionIndex" | "serviceDate" | "periodMismatchKeptAt">;

export function isOutOfPeriodDay(
    day: PeriodFitDay,
    record: { startDate: Date | null; endDate: Date | null },
    total: number,
    extendEndOnly = false,
): boolean {
    if (!record.endDate || !day.locked) return false;
    const index = day.caseSessionIndex ?? day.sessionIndex;
    const date = day.serviceDate.toISOString().slice(0, 10);
    if (!(index >= 1 && index <= total) || date > offset(record.endDate, 7)) return false;
    const afterEnd = date > record.endDate.toISOString().slice(0, 10);
    if (extendEndOnly) return afterEnd;
    return !!record.startDate && date >= offset(record.startDate, -7)
        && (date < record.startDate.toISOString().slice(0, 10) || afterEnd);
}

function isKeptOutOfPeriodDay(day: PeriodFitDay, record: Pick<service_record_case, "startDate" | "endDate">): boolean {
    return day.periodMismatchKeptAt != null
        && ((record.startDate !== null && day.serviceDate < record.startDate)
            || (record.endDate !== null && day.serviceDate > record.endDate));
}

export function plannedEndAfterPeriod(
    record: Pick<service_record_case, "endDate" | "requiredSessionCount" | "plannedSessions">,
    calendar: KrBusinessDayCalendar,
): string | null {
    const endDate = isoDate(record.endDate);
    if (!endDate || record.requiredSessionCount === null || record.plannedSessions === null) return null;
    const lastDate = parsePlannedVector(record.plannedSessions, record.requiredSessionCount, calendar)?.at(-1)?.serviceDate;
    return lastDate && lastDate > endDate ? lastDate : null;
}

export function hasAuthoritativeServiceRecordCount(record: {
    requiredSessionCount: number | null;
    currentRevisionId?: string | null;
    currentUsableRevisionId?: string | null;
    currentUsableDocumentVersion?: number | null;
    plannedSessions?: Prisma.JsonValue | null;
}): boolean {
    return record.requiredSessionCount !== null || record.currentRevisionId != null
        || record.currentUsableRevisionId != null || record.currentUsableDocumentVersion != null
        || record.plannedSessions != null;
}

export function servicePeriodSessionCount(
    startDate: Date | null | undefined,
    endDate: Date | null | undefined,
    fallback: number | null,
    calendar: KrBusinessDayCalendar,
    authoritative = false,
): number {
    // Confirmed revision rows carry the authoritative actual N. Legacy rows
    // retain the existing in-period cap used by the provider flow, while a
    // postponed span never inflates the stored count.
    if (authoritative) return fallback ?? 0;
    const startDateIso = isoDate(startDate);
    const endDateIso = isoDate(endDate);
    if (!startDateIso || !endDateIso) return fallback ?? 0;
    try {
        return serviceRecordSessionCount(startDate, endDate, fallback, calendar) ?? 0;
    } catch (error) {
        // Unsupported legacy years remain viewable. A presentation total of
        // zero means the authoritative N is unknown; the editor projection
        // carries the explicit blocker and never invents a weekday fallback.
        if (error instanceof UnsupportedKoreanHolidayYearError) return fallback ?? 0;
        throw error;
    }
}
/** Only period boundaries change here. Submitted dates, the plan and the owed N are facts. */
@Injectable()
export class ServiceRecordPeriodMismatchService {
    constructor(
        private readonly lifecycleService: ServiceRecordLifecycleService,
        @Inject(SERVICE_RECORD_EDIT_REPOSITORY)
        private readonly editRepository: Pick<IServiceRecordEditRepository, "loadSourceInTransaction">,
        @Optional() private readonly agentAutomationRecordStore?: AgentAutomationRecordStoreService,
    ) {}

    private async loadLocked(
        tx: Prisma.TransactionClient,
        params: PeriodParams,
        { actor, extendEndOnly = false, householdLock = false }: { actor: PeriodActor; extendEndOnly?: boolean; householdLock?: boolean },
    ) {
        const { branchId, clientId } = params;
        const scope = { branchId, clientId, caseId: params.caseId };
        const selected = await resolveAdminServiceRecordTarget(tx, scope, "write");
        if (!selected) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        const where = { branchId, clientId };
        const caseWhere = { ...where, id: selected.caseId, client: { branchId, deletedAt: null } };
        const discovered = await tx.service_record_case.findFirst({ where: caseWhere });
        const discoveredClient = await tx.client.findFirst({ where: { id: clientId, branchId } });
        if (!discovered || !discoveredClient) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        const schedules = await tx.employee_schedule.findMany({ where, orderBy: { id: "asc" } });
        // Shared order: client -> employees -> cases -> schedules/assignments/days.
        // Re-read the full target set after waiting for the lock, before any write.
        await lockServiceRecordWriteSet(tx, {
            branchId, clientId, ...(householdLock ? {} : { caseId: discovered.id }),
            scheduleIds: schedules.map((schedule) => schedule.id),
            expectedScheduleIds: schedules.map((schedule) => schedule.id),
            employeeIds: schedules.flatMap((schedule) => [schedule.primaryEmployeeId, schedule.secondaryEmployeeId]),
        });
        const current = await resolveServiceRecordCaseTarget(tx, scope);
        const record = await tx.service_record_case.findFirst({ where: caseWhere });
        const client = await tx.client.findFirst({ where: { id: clientId, branchId } });
        if (!record || record.id !== discovered.id || current.kind !== "resolved" || current.caseId !== discovered.id || !client) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
        }
        // Staff may correct finalized periods, but provider submission cannot reopen them.
        if (IMMUTABLE_FINALIZATION_STATUSES.has(record.status)
            && (actor !== "admin" || !DATE_EDITABLE_FINALIZED_STATUSES.has(record.status))) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_FINALIZED"));
        }
        const currentSchedules = await tx.employee_schedule.findMany({ where, orderBy: { id: "asc" } });
        const calendar = withClientServiceDays(params.calendar, client);
        const total = servicePeriodSessionCount(record.startDate, record.endDate, record.requiredSessionCount, calendar,
            hasAuthoritativeServiceRecordCount(record));
        const days = await tx.service_record_day.findMany({
            where: { branchId, serviceRecordCaseId: record.id, locked: true },
            orderBy: { caseSessionIndex: "asc" },
        });
        const outOfPeriod = days.filter((day) => isOutOfPeriodDay(day, record, total, extendEndOnly));
        return { record, client, schedules: currentSchedules, days, outOfPeriod, calendar, total };
    }

    async keepInTransaction(tx: Prisma.TransactionClient, params: PeriodParams & { sessionIndexes: number[] }): Promise<{ keptSessionIndexes: number[] }> {
        const { record, outOfPeriod } = await this.loadLocked(tx, params, { actor: "admin" });
        const indexes = params.sessionIndexes;
        if (!Array.isArray(indexes) || indexes.length === 0 || new Set(indexes).size !== indexes.length
            || indexes.some((index) => !Number.isInteger(index) || index < 1
                || !outOfPeriod.some((day) => (day.caseSessionIndex ?? day.sessionIndex) === index))) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/sessionIndexes", code: "INVALID_VALUE", location: "body",
                detail: "기간 밖에 제출된 회차를 선택해 주세요.",
            }));
        }
        // Preserve the first confirmation time, including when a caller retries.
        await tx.service_record_day.updateMany({
            where: { branchId: params.branchId, serviceRecordCaseId: record.id,
                id: { in: outOfPeriod.filter((day) => indexes.includes(day.caseSessionIndex ?? day.sessionIndex)).map((day) => day.id) },
                periodMismatchKeptAt: null },
            data: { periodMismatchKeptAt: new Date() },
        });
        return { keptSessionIndexes: indexes };
    }

    private async householdSyncRecords(tx: Prisma.TransactionClient, scope: { branchId: string; clientId: number }, confirmed: boolean) {
        const records = await tx.service_record_case.findMany({
            where: scope,
            select: {
                id: true, babyId: true, status: true, startDate: true, endDate: true, requiredSessionCount: true,
                currentRevisionId: true, currentUsableRevisionId: true, currentUsableDocumentVersion: true, plannedSessions: true,
            },
            orderBy: { id: "asc" },
        });
        const babies = confirmed
            ? await tx.client_baby.findMany({ where: { ...scope, active: true }, select: { id: true } })
            : [];
        const unbound = records.find(({ babyId }) => babyId === null);

        // Match ensureAllForClient's existing targets. Its result can also contain untouched rows.
        if ((unbound && babies.length > 1) || (babies.length === 0 && (confirmed || records.some(({ babyId }) => babyId !== null)))) {
            return { records, syncRecords: [] };
        }
        const activeBabyIds = new Set(babies.map(({ id }) => id));
        const syncRecords = records.filter(({ id, babyId, status }) =>
            !IMMUTABLE_FINALIZATION_STATUSES.has(status) && status !== SERVICE_RECORD_CASE_STATUS.MIGRATION_REVIEW_REQUIRED
            && (unbound ? id === unbound.id : babyId !== null && activeBabyIds.has(babyId)));
        return { records, syncRecords };
    }

    async fitInTransaction(
        tx: Prisma.TransactionClient,
        params: PeriodParams,
        { actor, extendEndOnly = false }: { actor: PeriodActor; extendEndOnly?: boolean },
    ): Promise<PeriodFitResult> {
        const { branchId, clientId } = params;
        await lockMessageAutomationBranch(tx, branchId);
        const { record, client, schedules, days, outOfPeriod, calendar, total } = await this.loadLocked(tx, params, {
            actor, extendEndOnly, householdLock: true,
        });
        const unchanged = { startDate: isoDate(record.startDate), endDate: isoDate(record.endDate), changed: false, scheduleIds: [] as number[] };
        if (!unchanged.endDate || (!extendEndOnly && !unchanged.startDate)) return unchanged;
        if (actor === "provider"
            && (client.serviceStatus === "terminated" || await readClientRecordCompletionLatch(tx, { branchId, clientId }))) return unchanged;
        const singleton = await resolveAdminServiceRecordTarget(tx, { branchId, clientId }, "overview");
        const household = singleton?.caseId !== record.id
            ? await this.householdSyncRecords(tx, { branchId, clientId }, client.fetalConfirmation === "CONFIRMED")
            : null;
        const candidates: PeriodFitDay[] = [...outOfPeriod];
        const siblings = household?.syncRecords.filter(({ id }) => id !== record.id) ?? [];
        const writtenDates = days.map((day) => isoDate(day.serviceDate)!);
        let hasKeptOutOfPeriodDay = days.some((day) => isKeptOutOfPeriodDay(day, record));
        if (siblings.length > 0) {
            const siblingPeriods = new Map(siblings.map((sibling) => [sibling.id, {
                record: sibling,
                total: servicePeriodSessionCount(sibling.startDate, sibling.endDate, sibling.requiredSessionCount, calendar,
                    hasAuthoritativeServiceRecordCount(sibling)),
            }]));
            const siblingDays = await tx.service_record_day.findMany({
                where: { branchId, serviceRecordCaseId: { in: [...siblingPeriods.keys()] }, locked: true },
                select: {
                    serviceRecordCaseId: true, locked: true, caseSessionIndex: true, sessionIndex: true,
                    serviceDate: true, periodMismatchKeptAt: true,
                },
            });
            for (const day of siblingDays) {
                const sibling = day.serviceRecordCaseId === null ? undefined : siblingPeriods.get(day.serviceRecordCaseId);
                if (!sibling) continue;
                writtenDates.push(isoDate(day.serviceDate)!);
                if (isOutOfPeriodDay(day, sibling.record, sibling.total, extendEndOnly)) candidates.push(day);
                hasKeptOutOfPeriodDay ||= isKeptOutOfPeriodDay(day, sibling.record);
            }
        }
        const submittedDates = candidates.filter((day) => day.periodMismatchKeptAt == null)
            .map((day) => day.serviceDate.toISOString().slice(0, 10));
        const participants = [record, ...siblings];
        const projectedEnds: string[] = [];
        // Projections include kept sessions, so a keep decision retains the extension-only path.
        if (actor === "provider" && !hasKeptOutOfPeriodDay) {
            // The submit transaction's candidate can be stale by the time these locks are acquired.
            for (const { id: caseId } of participants) {
                const source = await this.editRepository.loadSourceInTransaction(tx, branchId, { clientId, caseId });
                if (!source) continue;
                for (const day of source.sessions) {
                    if ((day.locked || day.submittedAt) && day.serviceDate) writtenDates.push(day.serviceDate);
                }
                const projection = resolveServiceRecordScheduleProjection(source, calendar);
                const last = projection.entries.at(-1)?.serviceDate;
                if (last && projection.blockingReasons.length === 0) projectedEnds.push(last);
            }
        }
        let useProjections = projectedEnds.length > 0;
        let mayShrink = projectedEnds.length === participants.length;
        const extensionPlannedEnds = () => participants.map((row) => plannedEndAfterPeriod(row, calendar))
            .filter((date): date is string => date !== null);
        const plannedEnds = useProjections ? projectedEnds : extensionPlannedEnds();
        if (submittedDates.length === 0 && plannedEnds.length === 0) return unchanged;
        let startDate = !extendEndOnly && unchanged.startDate ? [unchanged.startDate, ...submittedDates].sort()[0]! : unchanged.startDate;
        const clientStartDate = isoDate(client.startDate);
        const clientEndDate = isoDate(client.endDate);
        const storedEnds = [unchanged.endDate, ...(household
            ? [clientEndDate, ...household.syncRecords.map((row) => isoDate(row.endDate))]
            : [])].filter((date): date is string => date !== null);
        const endCandidates = [...submittedDates, ...plannedEnds];
        if (!mayShrink) endCandidates.push(...storedEnds);
        if (useProjections) {
            endCandidates.push(...writtenDates);
            const finalizedSiblings = mayShrink
                ? await tx.service_record_case.findMany({
                    where: { branchId, clientId, id: { not: record.id }, status: { in: [...IMMUTABLE_FINALIZATION_STATUSES] } },
                    select: { endDate: true },
                })
                : household?.records.filter((sibling) => sibling.id !== record.id && IMMUTABLE_FINALIZATION_STATUSES.has(sibling.status)) ?? [];
            for (const sibling of finalizedSiblings) {
                if (sibling.endDate) endCandidates.push(isoDate(sibling.endDate)!);
            }
        }
        if (household) {
            startDate = [startDate, clientStartDate, ...household.syncRecords.map((row) => isoDate(row.startDate))]
                .filter((value): value is string => value !== null).sort()[0] ?? null;
        }
        let endDate = endCandidates.sort().at(-1)!;
        if (mayShrink && [clientEndDate, ...participants.map((row) => isoDate(row.endDate))]
            .some((storedEnd) => storedEnd !== null && endDate < storedEnd)) {
            // The household write lock covers excluded cases and all client schedules.
            const writtenDays = await tx.service_record_day.findMany({
                where: {
                    branchId,
                    OR: [
                        { serviceRecordCase: { branchId, clientId } },
                        { serviceRecordCaseId: null, schedule: { branchId, clientId } },
                    ],
                    AND: [{ OR: [{ locked: true }, { submittedAt: { not: null } }] }],
                },
                select: { serviceDate: true },
            });
            for (const { serviceDate } of writtenDays) {
                const writtenDate = serviceDate.toISOString().slice(0, 10);
                if (writtenDate > endDate) endDate = writtenDate;
            }
        }
        if (mayShrink && clientEndDate && endDate < clientEndDate && schedules.some((schedule) =>
            isoDate(schedule.endDate) === clientEndDate && isoDate(schedule.startDate)! > endDate)) {
            // A schedule that follows the client end still needs a valid period after the fit.
            const extensionDates = [...submittedDates, ...extensionPlannedEnds()];
            if (extensionDates.length === 0) return unchanged;
            endDate = [...storedEnds, ...extensionDates].sort().at(-1)!;
            mayShrink = false;
            useProjections = false;
        }
        if (actor === "provider" && clientStartDate !== null && endDate < clientStartDate) return unchanged;
        const setClientStart = !!household || !extendEndOnly;
        const newStart = setClientStart ? (startDate ? new Date(`${startDate}T00:00:00.000Z`) : null) : record.startDate;
        const newEnd = new Date(`${endDate}T00:00:00.000Z`);
        const newClientEnd = !mayShrink && !household && extendEndOnly && clientEndDate && clientEndDate >= endDate ? client.endDate : newEnd;
        const clientEndMoves = isoDate(newClientEnd) !== clientEndDate;
        if (useProjections && !clientEndMoves && !participants.some((row) => isoDate(row.endDate) !== endDate)
            && (!setClientStart || (startDate === clientStartDate && participants.every((row) => isoDate(row.startDate) === startDate)))) return unchanged;
        const writes = schedules.map((schedule) => ({
            schedule,
            data: {
                ...(setClientStart && newStart && clientStartDate !== startDate
                    && isoDate(schedule.startDate) === clientStartDate ? { startDate: newStart } : {}),
                ...(clientEndMoves && isoDate(schedule.endDate) === clientEndDate ? { endDate: newEnd } : {}),
            },
        })).filter(({ data }) => Object.keys(data).length > 0);
        // All conflicts are checked before the fence or any date write.
        for (const { schedule, data } of writes) {
            await assertNoActiveEmployeeScheduleOverlap(tx, {
                branchId, clientId, primaryEmployeeId: schedule.primaryEmployeeId,
                secondaryEmployeeId: schedule.secondaryEmployeeId,
                startDate: data.startDate ?? schedule.startDate, endDate: data.endDate ?? schedule.endDate,
                replaced: schedule.replaced, excludeScheduleId: schedule.id,
            });
        }
        const scheduleIds = writes.map(({ schedule }) => schedule.id);
        await this.agentAutomationRecordStore?.appendScheduleWriteFence(tx, {
            branchId, clientId, mutationId: randomUUID(), scheduleIds,
        });
        for (const { schedule, data } of writes) {
            await tx.employee_schedule.updateMany({ where: { id: schedule.id, branchId, clientId }, data });
        }
        const scope = { branchId, clientId };
        const beforeCounts = await readClientCaseSessionCounts(tx, scope);
        await tx.client.updateMany({
            where: { id: clientId, branchId },
            data: {
                ...(setClientStart ? { startDate: newStart } : {}),
                endDate: newClientEnd,
                serviceStatus: await loadClientServiceStatus(tx, branchId, clientId, {
                    serviceStatus: client.serviceStatus,
                    startDate: setClientStart ? newStart : client.startDate,
                    endDate: newClientEnd,
                    bookingConfirmedAt: client.bookingConfirmedAt,
                }),
            },
        });
        await enqueueContractEndDateSync(tx, { ...scope, previousEndDate: clientEndDate });
        // Apply a completion only after the fit has finished writing the case periods and counts.
        let recordBecameComplete = false;
        const onFirstCompletion = () => { recordBecameComplete = true; };
        const recomputeOptions = { preserveVersion: false, onFirstCompletion };
        if (household) {
            const synced = await this.lifecycleService.ensureAllForClient(
                clientId, tx, calendar, undefined, onFirstCompletion, { deferSessionCut: true },
            );
            const previousCounts = new Map(household.syncRecords.map(({ id, requiredSessionCount }) => [id, requiredSessionCount]));
            const existingIds = new Set(household.records.map(({ id }) => id));
            const syncedTarget = previousCounts.has(record.id) ? synced.find(({ id }) => id === record.id) : undefined;
            for (const sibling of synced) {
                if (sibling.id === record.id) continue;
                const previousCount = previousCounts.get(sibling.id);
                if (previousCount === undefined && existingIds.has(sibling.id)) continue;
                if (previousCount !== undefined && previousCount !== sibling.requiredSessionCount) {
                    await tx.service_record_case.update({
                        where: { id: sibling.id, branchId }, data: { requiredSessionCount: previousCount },
                    });
                    // Recompute would derive a new count for a legacy null N.
                    if (previousCount !== null) await this.lifecycleService.recompute(sibling.id, tx, calendar, { preserveVersion: true, onFirstCompletion });
                }
                await refreshTokenExpiry(tx, branchId, sibling.id, newEnd, { raiseOnly: true });
            }
            await tx.service_record_case.update({
                where: { id: record.id, branchId },
                data: {
                    startDate: newStart, endDate: newEnd, requiredSessionCount: total,
                    ...(!syncedTarget ? { finalizationDueAt: getServiceRecordFinalizationDueAt(newEnd), version: { increment: 1 } } : {}),
                },
            });
            if (syncedTarget?.requiredSessionCount !== total) {
                await this.lifecycleService.recompute(record.id, tx, calendar, { preserveVersion: true, onFirstCompletion });
            }
            // The household fallback already writes the finalized target's due date and version.
            if (DATE_EDITABLE_FINALIZED_STATUSES.has(record.status)) {
                await this.lifecycleService.syncFinalizedPeriods(clientId, tx, branchId);
            }
        } else {
            const syncedRecord = await this.lifecycleService.ensureForClient(
                clientId, tx, calendar, onFirstCompletion, { deferSessionCut: true },
            );
            if (syncedRecord && syncedRecord.requiredSessionCount !== total) {
                await tx.service_record_case.update({
                    where: { id: record.id, branchId }, data: { requiredSessionCount: total },
                });
                if (!extendEndOnly) await this.lifecycleService.recompute(record.id, tx, calendar, recomputeOptions);
            }
            // Compare the old case period with the new client dates to update the due date and version.
            if (DATE_EDITABLE_FINALIZED_STATUSES.has(record.status)) {
                await this.lifecycleService.syncFinalizedPeriods(clientId, tx, branchId);
            }
            await tx.service_record_case.update({
                where: { id: record.id, branchId }, data: { startDate: newStart, endDate: newEnd },
            });
            if (extendEndOnly) await this.lifecycleService.recompute(record.id, tx, calendar, recomputeOptions);
        }
        await reconcileClientSessionCut(tx, scope, beforeCounts);
        await refreshTokenExpiry(tx, branchId, record.id, newEnd, { raiseOnly: true });
        await persistReevaluationIntents(tx, { branchId, clientId, scheduleIds, intentAt: new Date() });
        if (recordBecameComplete && await this.lifecycleService.applyCompletionInTransaction(tx, { branchId, clientId })) {
            const completed = await tx.client.findFirst({
                where: { branchId, id: clientId }, select: { endDate: true },
            });
            return { startDate, endDate: isoDate(completed?.endDate ?? newEnd), changed: true, scheduleIds, clientLatched: true };
        }
        return { startDate, endDate, changed: true, scheduleIds };
    }
}
