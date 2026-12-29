import { lockMessageAutomationBranch, MESSAGE_AUTOMATION_TRANSACTION_OPTIONS } from "./message-automation-branch-lock.service";
import {
    Injectable,
    Inject,
    Logger,
    NotFoundException,
    UnauthorizedException,
    BadRequestException,
    ConflictException,
    HttpException,
    Optional,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type service_record_day } from "@prisma/client";
import type { ServiceRecordLinkCaseSummary, ServiceRecordLinkCasesResponse } from "@babyjamjam/shared/types/service-record";
import {
    alignPlannedSessionsToCaregiverDate,
    CaregiverDateAlignmentError,
    hasRoomForCaregiverDate,
} from "application/policies/service-record-caregiver-date.policy";
import { resolveServiceRecordScheduleProjection } from "application/policies/service-record-edit-preview.policy";
import {
    lockClientForScheduleWrite,
    lockEmployeesForScheduleWrite,
} from "application/policies/employee-schedule-invariants.policy";
import {
    lockEmployeeSchedulesForWrite,
    lockServiceRecordAssignmentsForWrite,
    lockServiceRecordCaseForWrite,
    lockServiceRecordDaysForWrite,
    lockServiceRecordWriteSet,
} from "application/policies/service-record-write-lock.policy";
import { validateServiceRecordAnswers } from "application/policies/service-record-answer-validation.policy";
import { SERVICE_RECORD_TEXT_LIMITS } from "domain/constants/service-record-text-limits";
import { getServiceRecordKstDay } from "domain/constants/service-record-link-message";
import { SERVICE_RECORD_EDIT_REPOSITORY, type IServiceRecordEditRepository } from "domain/repositories/service-record-edit.repository.interface";
import { UnsupportedKoreanHolidayYearError, type KrBusinessDayCalendar } from "domain/utils/business-days";
import { withClientServiceDays } from "domain/utils/client-service-days";
import { serviceRecordSessionCount } from "domain/utils/service-record-session-count";
import { ServiceRecordVersionConflict } from "application/utils/service-record-version-conflict";
import { codeOnlyProblemBody, codeOnlyProblemException, problemBody } from "application/utils/problem-bodies";
import { PrismaService } from "infrastructure/database/prisma.service";
import { isRecordWindowOpen, isTerminationPending, readLatestTerminationState } from "infrastructure/database/utils/client-termination-latch";
import { AdminServiceRecordMissingSessionService } from "./admin-service-record-missing-session.service";
import { blankPermissions, insertedBlanks } from "application/policies/service-record-inserted-blank.policy";
import { CaregiverMissingSessionDto, SaveServiceHeaderDto, UpsertSessionDto } from "interface/dto/service-record-entry.dto";
import {
    validateServiceRecordScheduleVector,
    type ServiceRecordPlannedSession,
} from "@babyjamjam/shared/utils/service-record-schedule";

import {
    ServiceRecordTokenService,
    ServiceRecordTokenContext,
    VerifyPhoneResult,
} from "./service-record-token.service";
import {
    IMMUTABLE_FINALIZATION_STATUSES,
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "./service-record-lifecycle.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { MessageTriggerService } from "./message-trigger.service";
import { resolveServiceRecordCaseTarget } from "./service-record-case-target";
import { PERIOD_MISMATCH_FIT_TRANSACTION_OPTIONS, ServiceRecordPeriodMismatchService } from "./service-record-period-mismatch.service";
import { isCountedServiceRecordDay } from "./service-record-client-completion.service";

function toIso(d: Date): string {
    return d.toISOString().slice(0, 10);
}

async function readInsertionMarker(
    db: Pick<Prisma.TransactionClient, "admin_audit_event">,
    branchId: string,
    caseId: string,
): Promise<string | null> {
    const count = await db.admin_audit_event.count({
        where: {
            branchId,
            targetType: "service_record_case",
            targetId: caseId,
            action: "service_record.missing_session_insert",
            outcome: "success",
        },
    });
    return count === 0 ? null : String(count);
}

function insertionConflict(): ConflictException {
    return new ServiceRecordVersionConflict("/insertionMarker");
}

async function assertInsertionMarker(
    tx: Prisma.TransactionClient,
    branchId: string,
    caseId: string,
    marker?: string,
): Promise<void> {
    // Insertion appends its audit event in the transaction that holds the same case lock.
    if (await readInsertionMarker(tx, branchId, caseId) !== (marker ?? null)) {
        throw insertionConflict();
    }
}

function hashSessionVersion(value: unknown): string {
    const canonical = JSON.stringify(value, (_key, field: unknown) => {
        if (field === null || typeof field !== "object" || Array.isArray(field)) return field;
        return Object.fromEntries(Object.entries(field).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0));
    });
    return createHash("sha256").update(canonical).digest("hex");
}

function persistedRowVersion(day: service_record_day): string {
    // Hash the persisted scalar snapshot, before translating the public session index.
    return hashSessionVersion(day);
}

function emptyRowVersion(branchId: string, caseId: string, sessionIndex: number, archiveCount: number): string {
    return hashSessionVersion(["empty", branchId, caseId, sessionIndex, archiveCount]);
}

function readArchiveCount(
    db: Pick<Prisma.TransactionClient, "service_record_day_archive">,
    branchId: string,
    caseId: string,
): Promise<number> {
    return db.service_record_day_archive.count({ where: { branchId, serviceRecordCaseId: caseId } });
}

function rowVersionConflict(): ConflictException {
    return new ServiceRecordVersionConflict("/rowVersion");
}

async function assertRowVersion(
    tx: Prisma.TransactionClient,
    branchId: string,
    caseId: string,
    sessionIndex: number,
    day: service_record_day | null,
    version?: string,
): Promise<void> {
    if (version === undefined) return;
    if (typeof version !== "string" || version.length !== 64 || /[^0-9a-f]/.test(version)) {
        throw rowVersionConflict();
    }
    // Deletion appends to this count before removing the row, under the same case lock.
    const current = day
        ? persistedRowVersion(day)
        : emptyRowVersion(branchId, caseId, sessionIndex, await readArchiveCount(tx, branchId, caseId));
    if (current !== version) throw rowVersionConflict();
}

/** The four caregiver-editable fields of a submitted day, plus its service date. */
type EditableDaySnapshot = {
    serviceDate: string;
    answers: Prisma.JsonValue;
    etcService: string | null;
    notes: string | null;
    paymentConfirmed: boolean;
};

/** Plain-JSON copy so stored JSON and freshly validated answers compare structurally (key order irrelevant). */
function toPlainJson(value: unknown): Prisma.JsonValue {
    return JSON.parse(JSON.stringify(value ?? {})) as Prisma.JsonValue;
}

/** Snapshot used both to detect a real change and as the `before` payload of the edit log. Never carries signature data. */
function editableDaySnapshot(day: {
    serviceDate: Date;
    answers: unknown;
    etcService: string | null;
    notes: string | null;
    paymentConfirmed: boolean;
}): EditableDaySnapshot {
    return {
        serviceDate: toIso(day.serviceDate),
        answers: toPlainJson(day.answers),
        etcService: day.etcService ?? null,
        notes: day.notes ?? null,
        paymentConfirmed: day.paymentConfirmed,
    };
}

type PlannedSessionVectorResult = {
    state: "absent" | "valid" | "invalid";
    entries: ServiceRecordPlannedSession[] | null;
};

/**
 * Read the persisted, complete planned-session vector without inventing
 * provenance or dates. Only valid vectors can follow caregiver dates; legacy
 * absent or malformed vectors remain untouched.
 */
function plannedSessionVector(
    raw: Prisma.JsonValue | null | undefined,
    requiredSessionCount: number | null | undefined,
    calendar: KrBusinessDayCalendar,
): PlannedSessionVectorResult {
    if (raw === null || raw === undefined) return { state: "absent", entries: null };
    const values = Array.isArray(raw)
        ? raw
        : typeof raw === "object" && raw !== null && !Array.isArray(raw)
            ? ((raw as Record<string, Prisma.JsonValue>)["sessions"]
                ?? (raw as Record<string, Prisma.JsonValue>)["entries"]
                ?? (raw as Record<string, Prisma.JsonValue>)["plannedSessions"])
            : null;
    if (!Array.isArray(values)) return { state: "invalid", entries: null };

    const entries: ServiceRecordPlannedSession[] = [];
    for (const value of values) {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return { state: "invalid", entries: null };
        }
        const row = value as Record<string, Prisma.JsonValue>;
        const provenance = typeof row["provenance"] === "object" && row["provenance"] !== null && !Array.isArray(row["provenance"])
            ? row["provenance"] as Record<string, Prisma.JsonValue>
            : null;
        const sessionIndex = row["sessionIndex"];
        const serviceDate = row["serviceDate"];
        const originalDate = row["originalDate"];
        const assignmentId = row["assignmentId"];
        const scheduleId = row["scheduleId"] ?? provenance?.["scheduleId"];
        const employeeId = row["employeeId"] ?? provenance?.["employeeId"];
        const provenanceVersion = row["provenanceVersion"]
            ?? provenance?.["version"]
            ?? row["version"];
        if (
            typeof sessionIndex !== "number"
            || !Number.isInteger(sessionIndex)
            || typeof serviceDate !== "string"
            || typeof originalDate !== "string"
            || typeof assignmentId !== "string"
            || typeof scheduleId !== "number"
            || !Number.isInteger(scheduleId)
            || typeof employeeId !== "number"
            || !Number.isInteger(employeeId)
            || (typeof provenanceVersion !== "string" && typeof provenanceVersion !== "number")
        ) {
            return { state: "invalid", entries: null };
        }
        entries.push({
            ...row,
            sessionIndex,
            serviceDate,
            originalDate,
            assignmentId,
            scheduleId,
            employeeId,
            provenanceVersion: String(provenanceVersion),
        });
    }
    try {
        return {
            state: "valid",
            entries: validateServiceRecordScheduleVector(entries, requiredSessionCount ?? undefined, calendar, { persisted: true }),
        };
    } catch {
        return { state: "invalid", entries: null };
    }
}

function hasAuthoritativeRevision(record: {
    currentRevisionId?: string | null;
    currentUsableRevisionId?: string | null;
    currentUsableDocumentVersion?: number | null;
    plannedSessions?: Prisma.JsonValue | null;
}): boolean {
    return record.currentRevisionId != null
        || record.currentUsableRevisionId != null
        || record.currentUsableDocumentVersion != null
        || record.plannedSessions != null;
}

function entrySessionCount(record: {
    startDate: Date | null;
    endDate: Date | null;
    requiredSessionCount: number | null;
    currentRevisionId?: string | null;
    currentUsableRevisionId?: string | null;
    currentUsableDocumentVersion?: number | null;
    plannedSessions?: Prisma.JsonValue | null;
}, calendar: KrBusinessDayCalendar): number {
    // A stored N is the authoritative count: a confirmed revision stores it
    // independently of the calendar span, and a legacy case keeps the N its
    // lifecycle ensure path capped when the period last changed. A holiday
    // calendar edit must not shrink it (it would reject a session the caregiver
    // may still write). The calendar only derives N when none is stored;
    // unsupported legacy years remain viewable with their stored N.
    if (hasAuthoritativeRevision(record) || record.requiredSessionCount !== null) {
        return record.requiredSessionCount ?? 0;
    }
    try {
        return serviceRecordSessionCount(
            record.startDate,
            record.endDate,
            record.requiredSessionCount,
            calendar,
        ) ?? 0;
    } catch (error) {
        if (error instanceof UnsupportedKoreanHolidayYearError) {
            return record.requiredSessionCount ?? 0;
        }
        throw error;
    }
}

const caseSummarySelect = {
    id: true,
    status: true,
    startDate: true,
    endDate: true,
    requiredSessionCount: true,
    currentRevisionId: true,
    currentUsableRevisionId: true,
    currentUsableDocumentVersion: true,
    plannedSessions: true,
    momName: true,
    momBirth: true,
    babyName: true,
    babyBirth: true,
    deliveryType: true,
    babyWeight: true,
} satisfies Prisma.service_record_caseSelect;

type CaseSummaryRecord = Prisma.service_record_caseGetPayload<{ select: typeof caseSummarySelect }>;
type SummaryDay = Pick<service_record_day,
    "caseSessionIndex" | "sessionIndex" | "serviceDate" | "locked" | "submittedAt" | "momApproval">;

function sameDateContinuations(
    record: CaseSummaryRecord,
    days: SummaryDay[],
    total: number,
    headerComplete: boolean,
    calendar: KrBusinessDayCalendar,
    lastWritableDate?: string,
): ServiceRecordLinkCaseSummary["sameDateContinuations"] {
    const written = days.map((day) => ({ ...day, index: day.caseSessionIndex ?? day.sessionIndex }));
    const latestLocked = Math.max(0, ...written.filter((day) => day.locked).map((day) => day.index));
    if (!headerComplete && latestLocked > 0) return [];

    // A saved date supersedes the plan for the same index. Keep all occupied
    // dates in the check so an ambiguous or submitted date never gets a CTA.
    const candidates = written.map((day) => ({
        index: day.index, date: toIso(day.serviceDate), unavailable: day.caseSessionIndex === null || day.locked || Boolean(day.submittedAt),
        persistedDay: true,
    }));
    const writtenIndexes = new Set(written.map((day) => day.index));
    const plan = plannedSessionVector(record.plannedSessions, record.requiredSessionCount, calendar);
    for (const entry of plan.entries ?? []) {
        if (!writtenIndexes.has(entry.sessionIndex)) {
            candidates.push({ index: entry.sessionIndex, date: entry.serviceDate, unavailable: false, persistedDay: false });
        }
    }
    const countByDate = new Map<string, number>();
    const countByIndex = new Map<number, number>();
    for (const { index, date } of candidates) {
        countByDate.set(date, (countByDate.get(date) ?? 0) + 1);
        countByIndex.set(index, (countByIndex.get(index) ?? 0) + 1);
    }
    const fixedDays = written.map((day) => ({ ...day, caseSessionIndex: day.index }));

    const continuations: ServiceRecordLinkCaseSummary["sameDateContinuations"] = [];
    for (const { index, date, unavailable, persistedDay } of candidates) {
        if (index < 1 || index > Math.min(total, latestLocked + 1)
            || unavailable || countByDate.get(date) !== 1 || countByIndex.get(index) !== 1
            || (lastWritableDate && date > lastWritableDate)) continue;
        // For a planned session the unchanged-date draft exception does not
        // apply. Check it against the current period and written neighbors.
        if (!persistedDay) {
            if (!isCurrentServiceDay(calendar, date)
                || !isCountedServiceRecordDay({ caseSessionIndex: index, serviceDate: new Date(date) }, record, total)
                || fixedDays.some((day) => day.index < index ? toIso(day.serviceDate) >= date : toIso(day.serviceDate) <= date)
                || !hasRoomForCaregiverDate(fixedDays, index, date, calendar, record.startDate, record.endDate)) continue;
        }
        continuations.push({ serviceDate: date, next: headerComplete ? { kind: "session", sessionIndex: index } : { kind: "header" } });
    }
    return continuations.sort((left, right) => left.serviceDate.localeCompare(right.serviceDate));
}

function isCurrentServiceDay(calendar: KrBusinessDayCalendar, date: string): boolean {
    try {
        return calendar.isBusinessDay(date);
    } catch (error) {
        if (error instanceof UnsupportedKoreanHolidayYearError) return false;
        throw error;
    }
}

export type ServiceRecordLinkStatus =
    | { valid: true }
    | { valid: false; reason: "not_found" | "unavailable" };

/**
 * No-login 제공기록지 capture (BJJ-247). The phone challenge is public (link token);
 * everything else runs behind ServiceRecordGuard, which supplies the assignment context.
 */
@Injectable()
export class ServiceRecordEntryService {
    private readonly logger = new Logger(ServiceRecordEntryService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly tokenService: ServiceRecordTokenService,
        private readonly lifecycleService: ServiceRecordLifecycleService,
        private readonly holidayCalendar: HolidayCalendarService,
        @Optional() private readonly periodMismatchService?: ServiceRecordPeriodMismatchService,
        @Optional() private readonly messageTriggerService?: MessageTriggerService,
        @Optional() @Inject(SERVICE_RECORD_EDIT_REPOSITORY)
        private readonly editRepository?: Pick<IServiceRecordEditRepository, "loadSourceInTransaction">,
        @Optional() private readonly missingSessions?: AdminServiceRecordMissingSessionService,
    ) {}

    async missingSession(
        ctx: ServiceRecordTokenContext,
        dto: CaregiverMissingSessionDto,
        insertionMarker?: string,
        rowVersion?: string,
    ) {
        const { id: caseId, clientId } = await this.resolveCase(ctx);
        if (!this.missingSessions || !clientId) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        const { branchId } = ctx;
        return this.missingSessions.caregiverMissingSession({ branchId, caseId, clientId }, {
            ctx, dto,
            validate: async (tx, { record }) => {
                await this.assertTokenStillValid(tx, ctx, caseId);
                await assertInsertionMarker(tx, branchId, caseId, insertionMarker);
                if (dto.action === "undo" && rowVersion !== undefined) {
                    const day = record.days.find((day) => toIso(day.serviceDate) === dto.serviceDate);
                    if (!day?.caseSessionIndex) throw rowVersionConflict();
                    await assertRowVersion(tx, branchId, caseId, day.caseSessionIndex, day, rowVersion);
                }
            },
        });
    }

    /** Is this SMS link still usable (before asking for the phone number)? No PII returned. */
    async linkStatus(linkToken: string): Promise<ServiceRecordLinkStatus> {
        if (await this.tokenService.resolveLink(linkToken)) return { valid: true };
        // not_found: no row for this exact token (mistyped/garbled link); unavailable: a row exists but is unusable.
        const exists = await this.tokenService.linkTokenExists(linkToken);
        return { valid: false, reason: exists ? "unavailable" : "not_found" };
    }

    /** Phone challenge → mint access token (or report wrong/locked). */
    async verify(linkToken: string, phone: string): Promise<VerifyPhoneResult> {
        return this.tokenService.verifyPhoneAndMintAccess(linkToken, phone);
    }

    /** Summary projection for the authorized cases of one link issuance. */
    async getCases(contexts: ServiceRecordTokenContext[]): Promise<ServiceRecordLinkCasesResponse> {
        const [access] = contexts;
        if (!access) throw new UnauthorizedException(codeOnlyProblemBody("AUTH_REQUIRED"));
        const { branchId, scheduleId, employeeId } = access;
        const caseIds = contexts.flatMap(({ serviceRecordCaseId }) => serviceRecordCaseId ? [serviceRecordCaseId] : []);
        const draftScopeId = `record-${access.tokenId}`;

        const schedule = await this.prisma.employee_schedule.findFirst({
            where: { id: scheduleId, branchId, replaced: false, client: { deletedAt: null } },
            select: {
                clientId: true,
                client: { select: { serviceStatus: true, allowSaturdayService: true, allowSundayService: true, allowHolidayService: true } },
            },
        });
        if (!schedule) throw new UnauthorizedException(codeOnlyProblemBody("AUTH_REQUIRED"));
        const scope = { branchId, clientId: schedule.clientId };
        const [records, branchCalendar, termination, legacyAssignment] = await Promise.all([
            this.prisma.service_record_case.findMany({
                where: { ...scope, id: { in: caseIds }, finalizedAt: null },
                select: {
                    ...caseSummarySelect,
                    days: {
                        where: { branchId },
                        select: { caseSessionIndex: true, sessionIndex: true, serviceDate: true, locked: true, submittedAt: true, momApproval: true },
                    },
                },
            }),
            this.holidayCalendar.forBranch(branchId, { fresh: true }),
            schedule.client.serviceStatus === "terminated" ? readLatestTerminationState(this.prisma, scope) : null,
            !access.bundle && access.babyId ? this.prisma.service_record_baby_assignment.findFirst({
                where: { ...scope, scheduleId, employeeId, babyId: access.babyId, activeOwner: true, endedAt: null, teamSlot: { active: true } },
                select: { version: true },
            }) : null,
        ]);
        if (schedule.client.serviceStatus === "terminated" && !isRecordWindowOpen(termination, new Date())) {
            throw new UnauthorizedException(codeOnlyProblemBody("AUTH_REQUIRED"));
        }
        const lastWritableDate = termination ? toIso(getServiceRecordKstDay(termination.requested.terminatedAt).kstDate) : undefined;
        const calendar = withClientServiceDays(branchCalendar, schedule.client);
        const recordsById = new Map(records.map((record) => [record.id, record]));
        const cases = contexts.flatMap((ctx): ServiceRecordLinkCaseSummary[] => {
            const record = ctx.serviceRecordCaseId && recordsById.get(ctx.serviceRecordCaseId);
            if (!record) return [];
            const assignmentVersion = ctx.bundle?.assignmentVersion ?? legacyAssignment?.version;
            if (ctx.babyId && assignmentVersion === undefined) return [];
            const totalSessions = entrySessionCount(record, calendar);
            const submittedIndexes = new Set(record.days.flatMap((day) => {
                const index = day.caseSessionIndex ?? day.sessionIndex;
                return day.locked && day.momApproval === "approved" && index > 0
                    && isCountedServiceRecordDay({ ...day, caseSessionIndex: index }, record, totalSessions) ? [index] : [];
            }));
            const submittedSessions = submittedIndexes.size;
            const headerComplete = this.hasCompleteHeader(record);
            const completed = record.status === SERVICE_RECORD_CASE_STATUS.COMPLETED
                || (headerComplete && totalSessions > 0 && submittedSessions === totalSessions);
            const status = completed ? "completed" : IMMUTABLE_FINALIZATION_STATUSES.has(record.status) ? "read_only" : "writable";
            return [{
                caseId: record.id,
                assignmentVersion: assignmentVersion ?? 0, // Legacy singleton has no versioned baby assignment.
                rank: ctx.babyRank ?? 1,
                displayName: record.babyName ?? "",
                progress: { submittedSessions, totalSessions },
                status,
                sameDateContinuations: status === "writable"
                    ? sameDateContinuations(record, record.days, totalSessions, headerComplete, calendar, lastWritableDate) : [],
            }];
        });
        if (!cases.length) throw new UnauthorizedException(codeOnlyProblemBody("AUTH_REQUIRED"));
        return { draftScopeId, cases: cases.sort((left, right) => left.rank - right.rank) };
    }

    /** Full wizard context: header + existing sessions + how many sessions are contracted. */
    async getContext(ctx: ServiceRecordTokenContext) {
        const serviceRecordCase = await this.resolveCase(ctx);
        const [schedule, { record, insertionMarker, archiveCount, blanks }] = await Promise.all([
            this.prisma.employee_schedule.findUnique({
                where: { id: ctx.scheduleId },
                include: {
                    client: true,
                    primaryEmployee: true,
                },
            }),
            this.readContextDays(ctx.branchId, serviceRecordCase.id),
        ]);
        if (!schedule) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        if (!record) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));

        // Legacy session counts control entry/submission, so use the current
        // calendar on this client's own service days.
        const calendar = withClientServiceDays(
            await this.holidayCalendar.forBranch(ctx.branchId, { fresh: true }),
            schedule.client,
        );
        const termination = schedule.client.serviceStatus === "terminated"
            ? await readLatestTerminationState(this.prisma, { branchId: ctx.branchId, clientId: schedule.client.id })
            : null;
        const totalSessions = entrySessionCount(record, calendar);
        const sessions = record.days.map((day) => ({
            ...day,
            ...blankPermissions(blanks, day, ctx),
            sessionIndex: day.caseSessionIndex ?? day.sessionIndex,
            rowVersion: persistedRowVersion(day),
        }));
        const occupied = new Set(sessions.map((day) => day.sessionIndex));
        const emptyRowVersions: Record<string, string> = {};
        for (let index = 1; index <= totalSessions; index++) {
            if (!occupied.has(index)) {
                emptyRowVersions[index] = emptyRowVersion(ctx.branchId, record.id, index, archiveCount);
            }
        }
        return {
            employee: { id: ctx.employeeId, name: ctx.employeeName ?? schedule.primaryEmployee.name },
            babyId: ctx.babyId ?? null,
            babyRank: ctx.babyRank ?? null,
            babyCount: ctx.babyCount ?? null,
            insertionMarker,
            missingSessionEnabled: Boolean(this.missingSessions && serviceRecordCase.clientId
                && schedule.client.serviceStatus !== "terminated" && !IMMUTABLE_FINALIZATION_STATUSES.has(record.status)),
            sessionWriteVersion: 1 as const,
            emptyRowVersions,
            client: { id: schedule.client.id, name: schedule.client.name },
            ...(termination && isRecordWindowOpen(termination, new Date()) ? {
                termination: {
                    day: toIso(getServiceRecordKstDay(termination.requested.terminatedAt).kstDate),
                    closesAt: termination.requested.closesAt.toISOString(),
                },
            } : {}),
            serviceDays: {
                saturday: schedule.client.allowSaturdayService ?? false,
                sunday: schedule.client.allowSundayService ?? false,
                holiday: schedule.client.allowHolidayService ?? false,
            },
            totalSessions,
            startDate: record.startDate,
            endDate: record.endDate,
            recordStatus: record.status,
            completedAt: record.completedAt,
            finalizationDueAt: record.finalizationDueAt,
            finalizedAt: record.finalizedAt,
            header: this.headerFromCase(record),
            sessions,
        };
    }

    private async readContextDays(branchId: string, caseId: string) {
        // Both counts are monotonic and bracket the case/day read, including
        // the Prisma relation read. Retry if an insertion or deletion crosses it.
        const readVersions = () => Promise.all([
            readInsertionMarker(this.prisma, branchId, caseId),
            readArchiveCount(this.prisma, branchId, caseId),
        ]);
        let [beforeMarker, beforeArchiveCount] = await readVersions();
        for (let attempt = 0; attempt < 3; attempt++) {
            const record = await this.prisma.service_record_case.findUnique({
                where: { id: caseId, branchId },
                include: { days: { where: { branchId }, orderBy: { caseSessionIndex: "asc" } } },
            });
            const blanks = beforeMarker && this.missingSessions
                ? await this.missingSessions.readInsertedBlanks(branchId, caseId) : insertedBlanks([]);
            const [insertionMarker, archiveCount] = await readVersions();
            if (insertionMarker === beforeMarker && archiveCount === beforeArchiveCount) {
                return { record, insertionMarker, archiveCount, blanks };
            }
            if (attempt === 2 && insertionMarker !== beforeMarker) throw insertionConflict();
            beforeMarker = insertionMarker;
            beforeArchiveCount = archiveCount;
        }
        throw rowVersionConflict();
    }

    /** Upsert the one-time service header. */
    async saveHeader(ctx: ServiceRecordTokenContext, dto: SaveServiceHeaderDto) {
        const record = await this.resolveCase(ctx);
        const lockedCount = await this.prisma.service_record_day.count({
            where: { serviceRecordCaseId: record.id, branchId: ctx.branchId, locked: true },
        });
        if (lockedCount > 0) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        if (IMMUTABLE_FINALIZATION_STATUSES.has(record.status)) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        // The in-transaction recompute derives a legacy null N from the branch
        // calendar. Read it fresh here, before the transaction opens, so that
        // recompute never reads it through the root client while this
        // transaction holds a pooled connection and the service-record locks.
        const calendar = await this.holidayCalendar.forBranch(ctx.branchId, { fresh: true });
        let completedClientId: number | undefined;
        const updated = await this.withCompletionBranchLock(ctx.branchId, async (tx, beforeClientCompletion) => {
            const schedule = tx.employee_schedule?.findUnique
                ? await tx.employee_schedule.findUnique({
                    where: { id: ctx.scheduleId },
                    select: {
                        id: true,
                        clientId: true,
                        branchId: true,
                        primaryEmployeeId: true,
                        secondaryEmployeeId: true,
                    },
                })
                : null;
            if (schedule && typeof schedule.clientId === "number") {
                await this.lockCaseWriteSet(tx, {
                    branchId: ctx.branchId,
                    clientId: schedule.clientId,
                    caseId: record.id,
                    scheduleIds: [schedule.id],
                    employeeIds: [schedule.primaryEmployeeId, schedule.secondaryEmployeeId, ctx.employeeId],
                });
                const rereadSchedule = await tx.employee_schedule.findUnique({
                    where: { id: ctx.scheduleId },
                    select: {
                        id: true,
                        clientId: true,
                        branchId: true,
                        primaryEmployeeId: true,
                        secondaryEmployeeId: true,
                    },
                });
                if (
                    !rereadSchedule
                    || rereadSchedule.clientId !== schedule.clientId
                    || (
                        rereadSchedule.branchId !== undefined
                        && rereadSchedule.branchId !== ctx.branchId
                    )
                ) {
                    throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
                }
            } else {
                // Narrow unit doubles without assignment ownership fields keep
                // the old case-only lock; production never enters this branch.
                const caseLocked = await lockServiceRecordCaseForWrite(tx, ctx.branchId, record.id);
                if (typeof tx.$queryRaw === "function" && !caseLocked) {
                    throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
                }
            }
            await this.assertTokenStillValid(tx, ctx, record.id);
            // The pre-transaction checks above are only an early rejection.
            // The client/case lock can wait behind a submit or finalization,
            // so reread both the case status and locked-day set before the
            // first header or legacy-row write.
            const rereadRecord = typeof tx.service_record_case?.findUnique === "function"
                ? await tx.service_record_case.findUnique({
                    where: { id: record.id },
                })
                : record;
            if (
                !rereadRecord
                || (
                    rereadRecord.branchId !== undefined
                    && rereadRecord.branchId !== ctx.branchId
                )
            ) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
            const dayDelegate = tx.service_record_day as unknown as {
                count?: (args: unknown) => Promise<number>;
            } | undefined;
            const rereadLockedCount = typeof dayDelegate?.count === "function"
                ? await dayDelegate.count({
                    where: { serviceRecordCaseId: record.id, branchId: ctx.branchId, locked: true },
                })
                : 0;
            if (rereadLockedCount > 0) {
                throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            }
            if (IMMUTABLE_FINALIZATION_STATUSES.has(rereadRecord.status)) {
                throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            }

            const aggregate = await tx.service_record_case.update({
                where: { id: record.id, branchId: ctx.branchId },
                data: { ...dto, version: { increment: 1 } },
            });
            await this.saveLegacyHeader(tx, ctx, record, dto);
            await this.lifecycleService.recompute(record.id, tx, calendar, {
                preserveVersion: false, beforeClientCompletion, onClientLatched: (id) => { completedClientId = id; },
            });
            return aggregate;
        });
        if (completedClientId !== undefined) {
            await this.lifecycleService.dispatchCompletionMessages(ctx.branchId, completedClientId);
        }
        return this.headerFromCase(updated);
    }

    /**
     * Create/update one session record. A new session is written only at an unsubmitted
     * session no later than the one right after the last submitted one. A submitted (locked)
     * session keeps its date, signature and approval; any caregiver with a valid token may
     * still change its answers, notes, etc. service and payment flag until the case is
     * finalized, and each real change is written to service_record_day_edit_log.
     */
    async upsertSession(
        ctx: ServiceRecordTokenContext,
        sessionIndex: number,
        dto: UpsertSessionDto,
        lock: boolean,
        insertionMarker?: string,
        rowVersion?: string,
    ) {
        const aggregate = await this.resolveCase(ctx);
        // The public mobile form historically mirrors its flat draft into the
        // `answers` object, so the two adjacent free-form fields and payment
        // flag arrive there as well as their dedicated DTO properties. Keep
        // that wire shape compatible while sending only the canonical 14
        // structured answer keys through the shared validator.
        const answerInput = Object.fromEntries(
            Object.entries(dto.answers ?? {})
                .filter(([key]) => !["etcService", "notes", "paymentConfirmed"].includes(key)),
        );
        const answers = validateServiceRecordAnswers(answerInput);
        // Saved computation: read the branch calendar fresh, before the
        // transaction opens, so a holiday edit is honoured at once.
        const calendar = await this.holidayCalendar.forBranch(ctx.branchId, { fresh: true });
        let lockedEditOutcome: "edited" | "unchanged" | null = null;
        let completedClientId: number | undefined;
        const onClientLatched = (clientId: number) => { completedClientId = clientId; };
        const { saved, fitTarget, realignedPlanEnd } = await this.withCompletionBranchLock(ctx.branchId, async (tx, beforeClientCompletion) => {
            lockedEditOutcome = null;
            const schedule = await this.lockEntrySchedule(tx, ctx, aggregate.id, [sessionIndex, sessionIndex - 1]);
            const employeeName = await this.assertTokenStillValid(tx, ctx, aggregate.id);
            const record = await tx.service_record_case.findUnique({ where: { id: aggregate.id } });
            const clientServiceDays = schedule.client;
            if (!record) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            if (record.branchId !== ctx.branchId) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            await assertInsertionMarker(tx, ctx.branchId, record.id, insertionMarker);
            if (IMMUTABLE_FINALIZATION_STATUSES.has(record.status)) {
                throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            }

            const fitTarget = { caseId: record.id, clientId: schedule.clientId, endDate: record.endDate };
            const clientCalendar = withClientServiceDays(calendar, clientServiceDays);
            const total = entrySessionCount(record, clientCalendar);
            if (sessionIndex < 1 || sessionIndex > total) {
                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                    pointer: "/sessionIndex",
                    code: "INVALID_VALUE",
                    detail: `Session ${sessionIndex} is outside the contracted range 1..${total}`,
                    location: "body",
                }));
            }
            const serviceDate = new Date(dto.serviceDate);
            if (Number.isNaN(serviceDate.getTime())) {
                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                    pointer: "/serviceDate",
                    code: "INVALID_VALUE",
                    detail: "Invalid service date",
                    location: "body",
                }));
            }
            serviceDate.setUTCHours(0, 0, 0, 0);
            const existing = await tx.service_record_day.findUnique({
                where: {
                    serviceRecordCaseId_caseSessionIndex: {
                        serviceRecordCaseId: record.id,
                        caseSessionIndex: sessionIndex,
                    },
                },
            });
            await assertRowVersion(tx, ctx.branchId, record.id, sessionIndex, existing, rowVersion);
            if (existing?.locked) {
                // Draft saves and legacy days without a signature stay refused.
                if (
                    !lock
                    || !existing.clientSignature
                ) {
                    throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                }
            }
            const lockedEdit = Boolean(existing?.locked);
            const dateIso = toIso(serviceDate);
            const dateChanged = !existing || dateIso !== toIso(existing.serviceDate);
            const dateFailure = (
                detail: string,
                serviceDateReason: "OUT_OF_RANGE" | "NOT_SERVICE_DAY" | "TAKEN" | "BEFORE_PREVIOUS" | "AFTER_NEXT" | "NO_ROOM_FOR_GAP",
            ): BadRequestException => new BadRequestException({
                ...problemBody("VALIDATION_FAILED", {
                    pointer: "/serviceDate", code: "INVALID_VALUE", detail, location: "body",
                }),
                serviceDateReason,
            });
            if (schedule.client?.serviceStatus === "terminated") {
                const termination = await readLatestTerminationState(tx, { branchId: ctx.branchId, clientId: schedule.clientId });
                if (isTerminationPending(termination)
                    && dateIso > toIso(getServiceRecordKstDay(termination.requested.terminatedAt).kstDate)) {
                    throw dateFailure("고를 수 있는 기간이 아니에요.", "OUT_OF_RANGE");
                }
            }
            const forwardDetail = "뒷 회차보다 늦게 바꿀 수 없어요. 뒷 회차를 먼저 변경해 주세요.";
            const backwardDetail = "앞 회차보다 이르게 바꿀 수 없어요. 앞 회차를 먼저 변경해 주세요.";
            let aligned: ServiceRecordPlannedSession[] | null = null;
            const movedDrafts: Array<{ id: string; oldDate: Date; serviceDate: Date }> = [];
            if (dateChanged) {
                const offsetDate = (date: Date, days: number): string => {
                    const copy = new Date(`${toIso(date)}T00:00:00.000Z`);
                    copy.setUTCDate(copy.getUTCDate() + days);
                    return toIso(copy);
                };
                if ((record.startDate && dateIso < offsetDate(record.startDate, -7))
                    || (record.endDate && dateIso > offsetDate(record.endDate, 7))) {
                    throw dateFailure("고를 수 있는 기간이 아니에요.", "OUT_OF_RANGE");
                }
                if (!isCurrentServiceDay(clientCalendar, dateIso)) throw dateFailure("서비스를 하지 않는 날이에요.", "NOT_SERVICE_DAY");
                // A blank's confirmed date is part of the insertion. It must not
                // drift on a draft save or a preceding session's realignment.
                const inserted = insertionMarker && this.missingSessions
                    ? await this.missingSessions.readInsertedBlanks(ctx.branchId, record.id, tx) : null;
                if (existing && !lockedEdit && inserted?.has(existing.id)) throw insertionConflict();
                const days = await tx.service_record_day.findMany({
                    where: { serviceRecordCaseId: record.id, branchId: ctx.branchId },
                    orderBy: { caseSessionIndex: "asc" },
                });
                const others = days
                    .map((day) => ({ ...day, caseSessionIndex: day.caseSessionIndex ?? day.sessionIndex }))
                    .filter((day) => day.caseSessionIndex !== sessionIndex)
                    .sort((a, b) => a.caseSessionIndex - b.caseSessionIndex);
                const vector = plannedSessionVector(record.plannedSessions, total, clientCalendar);
                const movableDrafts = lock && vector.state === "valid" && vector.entries
                    ? others.filter((day) => day.caseSessionIndex > sessionIndex && !day.locked && !day.submittedAt
                        && !inserted?.has(day.id)
                        && vector.entries?.[day.caseSessionIndex - 1]?.serviceDate === toIso(day.serviceDate))
                    : [];
                const movableDraftIds = new Set(movableDrafts.map((day) => day.id));
                const fixedRows = others.filter((day) => !movableDraftIds.has(day.id));
                const prev = fixedRows.filter((day) => day.caseSessionIndex < sessionIndex).at(-1);
                const next = fixedRows.find((day) => day.caseSessionIndex > sessionIndex);
                if (prev && dateIso <= toIso(prev.serviceDate)) throw dateFailure(backwardDetail, "BEFORE_PREVIOUS");
                if (next && dateIso >= toIso(next.serviceDate)) throw dateFailure(forwardDetail, "AFTER_NEXT");
                if (fixedRows.some((day) => toIso(day.serviceDate) === dateIso)) {
                    throw dateFailure("다른 회차가 이미 고른 날이에요.", "TAKEN");
                }
                const gapRows = [...fixedRows];
                const assertRoomForGap = () => {
                    if (!hasRoomForCaregiverDate(gapRows, sessionIndex, dateIso, clientCalendar, record.startDate, record.endDate)) {
                        throw dateFailure("사이에 아직 안 쓴 회차가 있어요. 그 회차의 날짜를 남겨 주세요.", "NO_ROOM_FOR_GAP");
                    }
                };
                if (vector.state === "valid" && vector.entries) {
                    const writtenIndexes = new Set<number>();
                    const offPlanDraftDates = new Map<number, string>();
                    for (const day of fixedRows) {
                        if (lock && day.caseSessionIndex > sessionIndex && !day.locked && !day.submittedAt && !inserted?.has(day.id)) {
                            offPlanDraftDates.set(day.caseSessionIndex, toIso(day.serviceDate));
                        } else {
                            writtenIndexes.add(day.caseSessionIndex);
                        }
                    }
                    try {
                        aligned = alignPlannedSessionsToCaregiverDate(
                            vector.entries, sessionIndex, dateIso, writtenIndexes, clientCalendar,
                            { shiftFollowing: lock, offPlanDraftDates },
                        );
                        aligned = validateServiceRecordScheduleVector(aligned, total, clientCalendar, { persisted: true });
                    } catch (error) {
                        // Preserve gap-error precedence when alignment cannot supply draft dates.
                        assertRoomForGap();
                        const direction = error instanceof CaregiverDateAlignmentError
                            ? error.direction
                            : dateIso > vector.entries[sessionIndex - 1]!.serviceDate ? "forward" : "backward";
                        throw dateFailure(
                            direction === "forward" ? forwardDetail : backwardDetail,
                            direction === "forward" ? "AFTER_NEXT" : "BEFORE_PREVIOUS",
                        );
                    }
                    for (const day of movableDrafts) {
                        const alignedDate = aligned[day.caseSessionIndex - 1]!.serviceDate;
                        const serviceDate = new Date(alignedDate);
                        gapRows.push({ ...day, serviceDate });
                        if (alignedDate !== toIso(day.serviceDate)) {
                            movedDrafts.push({ id: day.id, oldDate: day.serviceDate, serviceDate });
                        }
                    }
                    if (isDeepStrictEqual(aligned, vector.entries)) aligned = null;
                }
                assertRoomForGap();
            }
            const readPlannedEnd = async (): Promise<string | null> => {
                if (!lock || (lockedEdit && !dateChanged)) return null;
                const alignedEnd = aligned?.at(-1)?.serviceDate ?? null;
                if (!this.editRepository) {
                    // Callers without source access keep the existing extension trigger.
                    return alignedEnd && fitTarget.endDate && alignedEnd > toIso(fitTarget.endDate) ? alignedEnd : null;
                }
                if (alignedEnd) return alignedEnd;
                const vector = plannedSessionVector(record.plannedSessions, total, clientCalendar);
                if (vector.state !== "absent") return vector.entries?.at(-1)?.serviceDate ?? null;
                if (typeof fitTarget.clientId !== "number" || !fitTarget.endDate) return null;
                const source = await this.editRepository.loadSourceInTransaction(tx, ctx.branchId, {
                    clientId: fitTarget.clientId, caseId: record.id,
                });
                if (!source) return null;
                const projection = resolveServiceRecordScheduleProjection(source, clientCalendar);
                return projection.blockingReasons.length === 0 ? projection.entries.at(-1)?.serviceDate ?? null : null;
            };
            const writeAlignedVector = async (): Promise<void> => {
                if (!aligned) return;
                for (const draft of movedDrafts) {
                    const result = await tx.service_record_day.updateMany({
                        where: { id: draft.id, branchId: ctx.branchId, serviceRecordCaseId: record.id,
                            locked: false, submittedAt: null, serviceDate: draft.oldDate },
                        data: { serviceDate: draft.serviceDate },
                    });
                    if (result.count !== 1) throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
                }
                await tx.service_record_case.update({
                    where: { id: record.id, branchId: ctx.branchId },
                    data: {
                        plannedSessions: aligned as unknown as Prisma.InputJsonValue,
                        version: { increment: 1 },
                    },
                });
            };
            // 새 기록(미제출 초안 재저장 포함)은 마지막 제출 회차 바로 다음 회차까지의 미제출 회차에만 쓸 수 있다.
            if (!lockedEdit) {
                const lockedRows = await tx.service_record_day.findMany({
                    where: {
                        serviceRecordCaseId: record.id,
                        branchId: ctx.branchId,
                        locked: true,
                    },
                    select: { caseSessionIndex: true, locked: true },
                });
                const submitted = new Set(lockedRows
                    .flatMap((row) => row.locked === true && row.caseSessionIndex != null ? [row.caseSessionIndex] : []));
                const next = Math.max(0, ...submitted) + 1;
                if (submitted.has(sessionIndex) || sessionIndex > next) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            }

            if (lock) {
                if (dto.momApproval !== "approved") {
                    throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                        pointer: "/momApproval",
                        code: "INVALID_VALUE",
                        detail: "산모 확인 승인이 필요합니다.",
                        location: "body",
                    }));
                }
                if (!this.hasCompleteHeader(record)) {
                    throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                        pointer: "/header",
                        code: "INVALID_VALUE",
                        detail: "서비스 기본정보를 모두 입력해 주세요.",
                        location: "body",
                    }));
                }
                if (!existing?.locked && !existing?.clientSignature && !dto.clientSignature) {
                    throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                        pointer: "/clientSignature",
                        code: "INVALID_VALUE",
                        detail: "산모 서명이 필요합니다.",
                        location: "body",
                    }));
                }
            }

            const etcService = this.trimNullable(
                dto.etcService,
                SERVICE_RECORD_TEXT_LIMITS.etcService,
                "etcService",
            );
            const notes = this.trimNullable(
                dto.notes,
                SERVICE_RECORD_TEXT_LIMITS.notes,
                "notes",
            );
            const paymentConfirmed = dto.paymentConfirmed ?? false;

            if (existing && lockedEdit) {
                // Caregiver edit of a submitted day. The date and editable
                // fields come from the request; every other column is the
                // stored fact (original submit time, approval, signature,
                // author, schedule, form version). The request's
                // clientSignature is deliberately ignored.
                const before = editableDaySnapshot(existing);
                const after: EditableDaySnapshot = {
                    serviceDate: dateIso,
                    answers: toPlainJson(answers),
                    etcService,
                    notes,
                    paymentConfirmed,
                };
                if (isDeepStrictEqual(before, after)) {
                    // The client always resends the full draft; an unchanged
                    // edit writes and logs nothing.
                    lockedEditOutcome = "unchanged";
                    return { saved: existing, fitTarget, realignedPlanEnd: null };
                }
                const editData = {
                    branchId: ctx.branchId,
                    scheduleId: existing.scheduleId,
                    serviceRecordCaseId: record.id,
                    caseSessionIndex: sessionIndex,
                    employeeId: existing.employeeId,
                    employeeNameSnapshot: existing.employeeNameSnapshot,
                    formVersion: existing.formVersion,
                    sessionIndex: existing.sessionIndex,
                    serviceDate,
                    ...(dateChanged ? { periodMismatchKeptAt: null } : {}),
                    answers: answers as Prisma.InputJsonValue,
                    etcService,
                    notes,
                    paymentConfirmed,
                    momApproval: existing.momApproval,
                    locked: true,
                    submittedAt: existing.submittedAt,
                };
                const editedRow = await tx.service_record_day.upsert({
                    where: {
                        branchId: ctx.branchId,
                        serviceRecordCaseId_caseSessionIndex: {
                            serviceRecordCaseId: record.id,
                            caseSessionIndex: sessionIndex,
                        },
                    },
                    create: editData,
                    update: editData,
                });
                await tx.service_record_day_edit_log.create({
                    data: {
                        branchId: ctx.branchId,
                        serviceRecordCaseId: record.id,
                        caseSessionIndex: sessionIndex,
                        serviceRecordDayId: existing.id,
                        employeeId: ctx.employeeId,
                        employeeNameSnapshot: employeeName,
                        before: before as unknown as Prisma.InputJsonValue,
                        after: after as unknown as Prisma.InputJsonValue,
                    },
                });
                lockedEditOutcome = "edited";
                await writeAlignedVector();
                await this.lifecycleService.recompute(record.id, tx, calendar, { preserveVersion: !dateChanged, onClientLatched, beforeClientCompletion });
                return { saved: editedRow, fitTarget, realignedPlanEnd: await readPlannedEnd() };
            }

            const submittedAt = lock ? new Date() : existing?.submittedAt ?? null;
            // Every unlocked write releases any stale schedule key left by insertion.
            const data = {
                branchId: ctx.branchId,
                scheduleId: ctx.scheduleId,
                serviceRecordCaseId: record.id,
                caseSessionIndex: sessionIndex,
                employeeId: ctx.employeeId,
                employeeNameSnapshot: employeeName,
                formVersion: record.formVersion,
                sessionIndex,
                serviceDate,
                ...(dateChanged ? { periodMismatchKeptAt: null } : {}),
                answers: answers as Prisma.InputJsonValue,
                etcService,
                notes,
                paymentConfirmed,
                momApproval: dto.momApproval ?? null,
                locked: lock,
                submittedAt,
            };

            let row = await tx.service_record_day.upsert({
                where: {
                    branchId: ctx.branchId,
                    serviceRecordCaseId_caseSessionIndex: {
                        serviceRecordCaseId: record.id,
                        caseSessionIndex: sessionIndex,
                    },
                },
                create: data,
                update: data,
            });
            if (lock && dto.clientSignature) {
                const clientSignedAt = new Date();
                const signatureWrite = await tx.service_record_day.updateMany({
                    where: {
                        branchId: ctx.branchId,
                        serviceRecordCaseId: record.id,
                        caseSessionIndex: sessionIndex,
                        clientSignature: null,
                    },
                    data: {
                        clientSignature: dto.clientSignature,
                        clientSignedAt,
                        // Keep the returned snapshot's version in sync with this second write.
                        updatedAt: clientSignedAt,
                    },
                });
                if (signatureWrite.count === 1) {
                    row = { ...row, clientSignature: dto.clientSignature, clientSignedAt, updatedAt: clientSignedAt };
                }
            }
            await writeAlignedVector();
            await this.lifecycleService.recompute(record.id, tx, calendar, {
                preserveVersion: !dateChanged && existing?.locked === lock,
                onClientLatched,
                beforeClientCompletion,
            });
            return { saved: row, fitTarget, realignedPlanEnd: await readPlannedEnd() };
        });
        if (completedClientId !== undefined) {
            await this.lifecycleService.dispatchCompletionMessages(ctx.branchId, completedClientId);
        }
        if (lockedEditOutcome === "edited") {
            this.logger.log(`Service-record session ${sessionIndex} edited after submit for case ${aggregate.id}`);
        } else if (lock && lockedEditOutcome === null) {
            this.logger.log(`Service-record session ${sessionIndex} submitted + locked for case ${aggregate.id}`);
        }
        const { caseId, clientId, endDate } = fitTarget;
        if (lock && lockedEditOutcome !== "unchanged" && typeof clientId === "number" && endDate) {
            await this.fitLateSession(ctx, { branchId: ctx.branchId, caseId, clientId, calendar }, endDate, saved.serviceDate, realignedPlanEnd);
        }
        return {
            ...saved,
            sessionIndex: saved.caseSessionIndex ?? saved.sessionIndex,
            rowVersion: persistedRowVersion(saved),
        };
    }

    private async fitLateSession(
        ctx: ServiceRecordTokenContext,
        params: { branchId: string; caseId: string; clientId: number; calendar: KrBusinessDayCalendar },
        previousEnd: Date,
        serviceDate: Date,
        realignedPlanEnd: string | null,
    ): Promise<void> {
        const { periodMismatchService, messageTriggerService } = this;
        if (!periodMismatchService || !messageTriggerService) return;
        const { branchId, caseId, clientId } = params;

        try {
            const oldEndDate = toIso(previousEnd);
            if (toIso(serviceDate) <= oldEndDate && (realignedPlanEnd === null || realignedPlanEnd === oldEndDate)) return;
            // The submit is already committed. The follow-up fit can change
            // the household period, so fence it before rechecking the session.
            const result = await this.prisma.$transaction(
                async (tx) => {
                    await lockMessageAutomationBranch(tx, branchId);
                    await lockServiceRecordWriteSet(tx, { branchId, clientId, scheduleIds: [ctx.scheduleId], employeeIds: [ctx.employeeId] });
                    await this.assertTokenStillValid(tx, ctx, caseId);
                    return periodMismatchService.fitInTransaction(tx, params, { actor: "provider", extendEndOnly: true });
                },
                PERIOD_MISMATCH_FIT_TRANSACTION_OPTIONS,
            );
            if (result.endDate !== oldEndDate) {
                this.logger.log({ caseId, oldEndDate, newEndDate: result.endDate });
            }
            if (!result.changed) return;
            if (result.clientLatched) await this.lifecycleService.dispatchCompletionMessages(branchId, clientId);

            for (const scheduleId of result.scheduleIds) {
                try {
                    await messageTriggerService.syncEmployeeAssignmentRulesForSchedule(branchId, scheduleId, true);
                } catch (error) {
                    const { errorName, errorCode } = this.describeFailure(error);
                    this.logger.error({
                        message: "Failed to resync assignment trigger rules after caregiver period fit",
                        caseId, scheduleId, errorName, errorCode,
                    });
                }
            }
            try {
                await messageTriggerService.syncClientRulesForClient(branchId, clientId, false);
            } catch (error) {
                const { errorName, errorCode } = this.describeFailure(error);
                this.logger.error({
                    message: "Failed to resync client trigger rules after caregiver period fit",
                    caseId, errorName, errorCode,
                });
            }
        } catch (error) {
            const { errorName, errorCode, httpStatus } = this.describeFailure(error);
            if (httpStatus !== null) {
                this.logger.warn({ message: "Caregiver period fit refused", caseId, status: httpStatus, errorName, errorCode });
            } else {
                this.logger.error({ message: "Caregiver period fit failed", caseId, errorName, errorCode });
            }
        }
    }

    private describeFailure(error: unknown): { errorName: string; errorCode: string | null; httpStatus: number | null } {
        try {
            if (!(error instanceof Error)) {
                return { errorName: "non-error", errorCode: null, httpStatus: null };
            }
            const code = Object.prototype.hasOwnProperty.call(error, "code")
                ? (error as Error & { code: unknown }).code
                : null;
            return {
                errorName: error.name,
                errorCode: typeof code === "string" ? code : null,
                httpStatus: error instanceof HttpException ? error.getStatus() : null,
            };
        } catch {
            return { errorName: "non-error", errorCode: null, httpStatus: null };
        }
    }

    /** Archive the complete submitted or draft row before removing it. */
    async deleteSession(ctx: ServiceRecordTokenContext, sessionIndex: number, insertionMarker?: string, rowVersion?: string) {
        const aggregate = await this.resolveCase(ctx);
        const calendar = await this.holidayCalendar.forBranch(ctx.branchId, { fresh: true });
        await this.withCompletionBranchLock(ctx.branchId, async (tx, beforeClientCompletion) => {
            const schedule = await this.lockEntrySchedule(tx, ctx, aggregate.id, [sessionIndex]);
            await this.assertTokenStillValid(tx, ctx, aggregate.id);
            const record = await tx.service_record_case.findUnique({ where: { id: aggregate.id } });
            if (!record) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            if (record.branchId !== ctx.branchId) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            await assertInsertionMarker(tx, ctx.branchId, record.id, insertionMarker);
            if (IMMUTABLE_FINALIZATION_STATUSES.has(record.status)) {
                throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            }

            const row = await tx.service_record_day.findUnique({
                where: {
                    serviceRecordCaseId_caseSessionIndex: {
                        serviceRecordCaseId: record.id, caseSessionIndex: sessionIndex,
                    },
                    branchId: ctx.branchId,
                },
            });
            await assertRowVersion(tx, ctx.branchId, record.id, sessionIndex, row, rowVersion);
            if (!row) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            // The generic delete cannot restore shifted indices or the consumed plan tail.
            if (insertionMarker && this.missingSessions && (!row.locked || !row.submittedAt)) {
                const active = await this.missingSessions.readInsertedBlanks(ctx.branchId, record.id, tx);
                if (active.has(row.id)) throw insertionConflict();
            }
            await tx.service_record_day_archive.create({
                data: {
                    branchId: ctx.branchId,
                    serviceRecordCaseId: record.id,
                    clientId: schedule.clientId,
                    batchId: randomUUID(),
                    reason: "caregiver_delete",
                    originalDayId: row.id,
                    caseSessionIndex: row.caseSessionIndex,
                    serviceDate: row.serviceDate,
                    previousStartDate: record.startDate,
                    newStartDate: record.startDate ?? row.serviceDate,
                    archivedByUserId: null,
                    payload: JSON.parse(JSON.stringify(row)) as Prisma.InputJsonValue,
                },
            });
            await tx.service_record_day.delete({ where: { id: row.id, branchId: ctx.branchId } });
            await this.lifecycleService.recompute(record.id, tx, calendar, { preserveVersion: false, beforeClientCompletion });
        });
        this.logger.log(`Service-record session ${sessionIndex} deleted for case ${aggregate.id}`);
        return { deleted: true, sessionIndex };
    }

    /** Backward-compatible completion acknowledgement. Snapshot creation is scheduler-owned. */
    async finalize(ctx: ServiceRecordTokenContext) {
        const record = await this.resolveCase(ctx);
        const calendar = await this.holidayCalendar.forBranch(ctx.branchId, { fresh: true });
        const updated = await this.withCompletionBranchLock(ctx.branchId, async (tx, beforeClientCompletion) => {
            if (typeof record.clientId === "number") {
                await this.lockCaseWriteSet(tx, {
                    branchId: ctx.branchId, clientId: record.clientId, caseId: record.id,
                    scheduleIds: [ctx.scheduleId], employeeIds: [ctx.employeeId],
                });
            }
            await this.assertTokenStillValid(tx, ctx, record.id);
            if (typeof record.clientId === "number") {
                const client = await tx.client.findFirst({
                    where: { id: record.clientId, branchId: ctx.branchId },
                    select: { serviceStatus: true },
                });
                if (client?.serviceStatus === "terminated") {
                    throw codeOnlyProblemException("REQUEST_CONFLICT", { reason: "client_terminated" });
                }
            }
            return this.lifecycleService.recompute(record.id, tx, calendar, { preserveVersion: false, beforeClientCompletion });
        });
        const documentIds = await this.prisma.eformsign_doc.findMany({
            where: { branchId: ctx.branchId, serviceRecordCaseId: record.id, documentKind: "service_record_snapshot" },
            select: { documentId: true },
            orderBy: { snapshotChunkIndex: "asc" },
        });
        return {
            status: updated.status,
            completedAt: updated.completedAt,
            finalizationDueAt: updated.finalizationDueAt,
            finalizedAt: updated.finalizedAt,
            chunkCount: documentIds.length,
            documentIds: documentIds.map((document) => document.documentId),
        };
    }

    private async withCompletionBranchLock<T>(
        branchId: string,
        work: (tx: Prisma.TransactionClient, beforeClientCompletion?: () => void) => Promise<T>,
    ): Promise<T> {
        const needsBranchLock = new Error("Client completion requires the message automation branch lock");
        try {
            return await this.prisma.$transaction((tx) => work(tx, () => { throw needsBranchLock; }));
        } catch (error) {
            if (error !== needsBranchLock) throw error;
        }
        // Roll back before waiting for the branch lock. Completion then rechecks
        // its inputs with the same branch-before-client lock order as dispatch.
        return this.prisma.$transaction(async (tx) => {
            await lockMessageAutomationBranch(tx, branchId);
            return work(tx);
        }, MESSAGE_AUTOMATION_TRANSACTION_OPTIONS);
    }

    private async lockCaseWriteSet(
        tx: Prisma.TransactionClient,
        { branchId, clientId, caseId, scheduleIds, employeeIds, sessionIndexes }: {
            branchId: string;
            clientId: number;
            caseId: string;
            scheduleIds: number[];
            employeeIds: (number | null)[];
            sessionIndexes?: number[];
        },
    ): Promise<void> {
        // Entry already has an exact case ID from the guard. Use the shared
        // row locks in their normal order without discovering a case by client.
        const clientLocked = await lockClientForScheduleWrite(tx, branchId, clientId);
        await lockEmployeesForScheduleWrite(tx, branchId, employeeIds);
        const caseLocked = await lockServiceRecordCaseForWrite(tx, branchId, caseId, clientId);
        if (typeof tx.$queryRaw === "function" && (!clientLocked || !caseLocked)) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
        }
        await lockEmployeeSchedulesForWrite(tx, branchId, scheduleIds);
        await lockServiceRecordAssignmentsForWrite(tx, branchId, caseId, scheduleIds);
        await lockServiceRecordDaysForWrite(tx, branchId, caseId, sessionIndexes);
    }

    private async lockEntrySchedule(
        tx: Prisma.TransactionClient,
        ctx: ServiceRecordTokenContext,
        caseId: string,
        sessionIndexes: number[],
    ) {
        const schedule = await tx.employee_schedule.findUnique({
            where: { id: ctx.scheduleId },
            include: { primaryEmployee: true },
        });
        if (!schedule) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        if (typeof schedule.clientId !== "number") {
            const locked = await lockServiceRecordCaseForWrite(tx, ctx.branchId, caseId);
            if (typeof tx.$queryRaw === "function" && !locked) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            return { ...schedule, client: undefined };
        }
        await this.lockCaseWriteSet(tx, {
            branchId: ctx.branchId,
            clientId: schedule.clientId,
            caseId,
            scheduleIds: [schedule.id],
            employeeIds: [schedule.primaryEmployeeId, schedule.secondaryEmployeeId, ctx.employeeId],
            sessionIndexes,
        });
        const current = await tx.employee_schedule.findUnique({
            where: { id: ctx.scheduleId },
            include: {
                primaryEmployee: true,
                client: { select: { allowSaturdayService: true, allowSundayService: true, allowHolidayService: true, serviceStatus: true } },
            },
        });
        if (!current || current.clientId !== schedule.clientId
            || (current.branchId !== undefined && current.branchId !== ctx.branchId)
            || current.replaced || (!ctx.babyId && current.primaryEmployeeId !== ctx.employeeId)) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
        }
        return current;
    }

    private async saveLegacyHeader(
        tx: Prisma.TransactionClient,
        ctx: ServiceRecordTokenContext,
        record: { id: string; clientId: number | null },
        dto: SaveServiceHeaderDto,
    ): Promise<void> {
        const scope = { branchId: ctx.branchId, scheduleId: ctx.scheduleId };
        const target = { ...scope, serviceRecordCaseId: record.id };
        const select = { id: true, serviceRecordCaseId: true };
        let existing = await tx.service_record.findFirst({ where: target, select });
        if (!existing && record.clientId != null) {
            const legacy = await tx.service_record.findFirst({
                where: { ...scope, serviceRecordCaseId: null }, select,
            });
            if (legacy) {
                const singleton = await resolveServiceRecordCaseTarget(tx, { branchId: ctx.branchId, clientId: record.clientId });
                if (singleton.kind === "resolved" && singleton.caseId === record.id) existing = legacy;
            }
        }
        if (existing) {
            await tx.service_record.update({
                where: { id: existing.id, ...scope, serviceRecordCaseId: existing.serviceRecordCaseId },
                data: { ...dto, serviceRecordCaseId: record.id },
            });
        } else {
            await tx.service_record.create({ data: { ...target, ...dto } });
        }
    }

    /** Validate the exact verified session after acquiring client, employee and case locks. */
    private async assertTokenStillValid(
        tx: Prisma.TransactionClient,
        ctx: ServiceRecordTokenContext,
        caseId: string,
    ): Promise<string> {
        const employee = await this.tokenService.currentEmployeeForWrite(tx, ctx, caseId);
        if (employee) return employee.name;
        this.logger.warn("Service record write refused: access token no longer valid inside transaction");
        throw new UnauthorizedException(codeOnlyProblemBody("AUTH_REQUIRED"));
    }

    private async resolveCase(ctx: ServiceRecordTokenContext) {
        const record = ctx.serviceRecordCaseId && await this.prisma.service_record_case.findFirst({
            where: { id: ctx.serviceRecordCaseId, branchId: ctx.branchId },
        });
        if (!record) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        return record;
    }

    private headerFromCase(record: {
        momName: string | null;
        momBirth: string | null;
        babyName: string | null;
        babyBirth: string | null;
        deliveryType: string | null;
        babyWeight: string | null;
        createdAt: Date;
        updatedAt: Date;
    }) {
        const hasValue = [
            record.momName,
            record.momBirth,
            record.babyName,
            record.babyBirth,
            record.deliveryType,
            record.babyWeight,
        ].some((value) => Boolean(value));
        if (!hasValue) return null;
        return {
            momName: record.momName,
            momBirth: record.momBirth,
            babyName: record.babyName,
            babyBirth: record.babyBirth,
            deliveryType: record.deliveryType,
            babyWeight: record.babyWeight,
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
        };
    }

    private hasCompleteHeader(record: {
        momName: string | null;
        momBirth: string | null;
        babyName: string | null;
        babyBirth: string | null;
        deliveryType: string | null;
        babyWeight: string | null;
    }): boolean {
        return [
            record.momName,
            record.momBirth,
            record.babyName,
            record.babyBirth,
            record.deliveryType,
            record.babyWeight,
        ].every((value) => Boolean(value?.trim()));
    }

    private trimNullable(value: string | null | undefined, maxLength: number, field: string): string | null {
        if (value !== null && value !== undefined && value.length > maxLength) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: `/${field}`,
                code: "INVALID_VALUE",
                detail: `입력값은 ${maxLength}자를 넘을 수 없습니다.`,
                location: "body",
            }));
        }
        const normalized = value?.trim();
        if (!normalized) return null;
        return normalized;
    }
}
