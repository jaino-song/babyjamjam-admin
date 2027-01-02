import type { ServiceRecordEditSource, ServiceRecordEditSourceDay } from "./service-record-edit.repository.interface";
import { clientRecordCompletionTabWhere, clientRecordIncompleteWhere } from "./client-record-completion";
import { ClientEntity } from "domain/entities/client.entity";
import {
    SERVICE_STATUS,
    SERVICE_RECORD_COMPLETION_RULE_START_DATE,
    computeServiceStatus,
    type ClientCalendarDate,
    type ClientRecordCompletion,
    type ServiceStatusType,
} from "domain/value-objects/service-status.vo";
import { isoDateInKorea, type KrBusinessDayCalendar } from "domain/utils/business-days";
import type { Prisma } from "@prisma/client";

export type AutomaticServiceStatusUpdateResult = "updated" | "stale";

export interface PaginatedResult<T> {
    data: T[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
}

export interface ClientListPage extends PaginatedResult<ClientEntity> {
    recordCompletion: ReadonlyMap<number, ClientRecordCompletion>;
}

export const CLIENT_LIST_TAB_VALUES = [
    "all",
    SERVICE_STATUS.PRE_BOOKING,
    SERVICE_STATUS.WAITING,
    SERVICE_STATUS.REPLACEMENT_REQUESTED,
    SERVICE_STATUS.ACTIVE,
    SERVICE_STATUS.COMPLETED,
    // A display tab, not a stored status: service ended but the service record is incomplete.
    "record_incomplete",
    SERVICE_STATUS.TERMINATED,
] as const;

export type ClientListTab = (typeof CLIENT_LIST_TAB_VALUES)[number];

export interface ClientListSummary {
    total: number;
    byTab: Record<ClientListTab, number>;
    dueDate: {
        thisMonth: number;
        nextMonth: number;
    };
    serviceEnd: {
        count: number;
        from: string;
        to: string;
    };
}

interface KoreaCalendarDate {
    year: number;
    month: number;
    day: number;
}

export interface ClientListDateRanges {
    today: string;
    threeDaysLater: string;
    todayStart: Date;
    tomorrowStart: Date;
    threeDaysLaterEndExclusive: Date;
    thisMonthStart: Date;
    nextMonthStart: Date;
    nextMonthEndExclusive: Date;
}

const MANUAL_CLIENT_SERVICE_STATUSES = [
    SERVICE_STATUS.TERMINATED,
    SERVICE_STATUS.REPLACEMENT_REQUESTED,
] as const;

function parseKoreaCalendarDate(isoDate: string): KoreaCalendarDate {
    const [year = "0", month = "0", day = "0"] = isoDate.split("-");
    return { year: Number(year), month: Number(month), day: Number(day) };
}

function formatKoreaCalendarDate(date: KoreaCalendarDate): string {
    return [date.year, date.month, date.day]
        .map((value, index) => index === 0 ? String(value).padStart(4, "0") : String(value).padStart(2, "0"))
        .join("-");
}

function shiftCalendarDays(isoDate: string, days: number): string {
    const { year, month, day } = parseKoreaCalendarDate(isoDate);
    const shifted = new Date(Date.UTC(year, month - 1, day + days));
    return formatKoreaCalendarDate({
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
    });
}

function firstOfMonth(isoDate: string, monthOffset: number): string {
    const { year, month } = parseKoreaCalendarDate(isoDate);
    const shifted = new Date(Date.UTC(year, month - 1 + monthOffset, 1));
    return formatKoreaCalendarDate({
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: 1,
    });
}

function dateOnlyStart(isoDate: string): Date {
    return new Date(`${isoDate}T00:00:00.000Z`);
}

export function getClientListDateRanges(now = new Date()): ClientListDateRanges {
    const today = isoDateInKorea(now);
    const tomorrow = shiftCalendarDays(today, 1);
    const threeDaysLater = shiftCalendarDays(today, 3);
    const dayAfterThreeDays = shiftCalendarDays(today, 4);
    const thisMonthStart = firstOfMonth(today, 0);
    const nextMonthStart = firstOfMonth(today, 1);
    const monthAfterNextStart = firstOfMonth(today, 2);

    return {
        today,
        threeDaysLater,
        todayStart: dateOnlyStart(today),
        tomorrowStart: dateOnlyStart(tomorrow),
        threeDaysLaterEndExclusive: dateOnlyStart(dayAfterThreeDays),
        thisMonthStart: dateOnlyStart(thisMonthStart),
        nextMonthStart: dateOnlyStart(nextMonthStart),
        nextMonthEndExclusive: dateOnlyStart(monthAfterNextStart),
    };
}

/**
 * The Korean calendar day containing `date`, as the UTC-midnight bounds a `@db.Date` column
 * compares against (`gte` start, `lt` nextDayStart). Never use the runtime's local timezone:
 * deployed containers run in UTC, one calendar day behind Korea from 00:00 to 08:59 KST.
 */
export function getClientCalendarDayRange(date: Date): { dayStart: Date; nextDayStart: Date } {
    const day = isoDateInKorea(date);
    return { dayStart: dateOnlyStart(day), nextDayStart: dateOnlyStart(shiftCalendarDays(day, 1)) };
}

/**
 * The Korean calendar day containing `date`, as the instants a timestamp column compares
 * against (`gte` start, `lt` endExclusive): KST midnight to the next KST midnight.
 */
export function getKstDayInstantRange(date: Date): { start: Date; endExclusive: Date } {
    const day = isoDateInKorea(date);
    return {
        start: new Date(`${day}T00:00:00.000+09:00`),
        endExclusive: new Date(`${shiftCalendarDays(day, 1)}T00:00:00.000+09:00`),
    };
}

/**
 * "Today through `days` days from now" on the Korean calendar, as UTC-midnight bounds for a
 * `@db.Date` column (`gte` start, `lt` endExclusive). The last day is included.
 */
export function getClientDateWindow(
    days: number,
    now = new Date(),
): { start: Date; endExclusive: Date } {
    const today = isoDateInKorea(now);
    return {
        start: dateOnlyStart(today),
        endExclusive: dateOnlyStart(shiftCalendarDays(today, days + 1)),
    };
}

/**
 * The date-only status: the stored manual states are preserved; every other
 * state follows booking confirmation and the service period dates on the
 * authoritative Korean calendar date. The status the client list SHOWS also
 * looks at the client's service records: resolveClientServiceState.
 */
export function getEffectiveClientServiceStatus(
    currentStatus: string | null,
    startDate: Date | null,
    endDate: Date | null,
    bookingConfirmedAt: Date | null,
    now = new Date(),
): ServiceStatusType {
    return computeServiceStatus(currentStatus, startDate, endDate, bookingConfirmedAt, now);
}

function nonManualClientServiceStatusWhere(): Prisma.clientWhereInput {
    return {
        OR: [
            { serviceStatus: null },
            { serviceStatus: { notIn: [...MANUAL_CLIENT_SERVICE_STATUSES] } },
        ],
    };
}

function withNonManualStatus(
    predicates: Prisma.clientWhereInput[],
): Prisma.clientWhereInput {
    return {
        AND: [nonManualClientServiceStatusWhere(), ...predicates],
    };
}

export function clientListTabWhere(
    tab: Exclude<ClientListTab, "all">,
    branchId: string,
    todayStart = getClientListDateRanges().todayStart,
    ruleStartDate: ClientCalendarDate | null = SERVICE_RECORD_COMPLETION_RULE_START_DATE,
    latchedClientIds: readonly number[] = [],
): Prisma.clientWhereInput {
    const latch = { id: { in: [...latchedClientIds] } };
    const excludeLatch = latchedClientIds.length ? [{ NOT: latch }] : [];
    switch (tab) {
        case SERVICE_STATUS.PRE_BOOKING:
            return withNonManualStatus([
                { OR: [{ bookingConfirmedAt: null }, { startDate: null }, { endDate: null }] },
            ]);
        case SERVICE_STATUS.WAITING:
            return withNonManualStatus([
                { bookingConfirmedAt: { not: null } },
                { startDate: { gt: todayStart } },
                ...excludeLatch,
                { endDate: { not: null } },
            ]);
        case SERVICE_STATUS.ACTIVE:
            return withNonManualStatus([
                { bookingConfirmedAt: { not: null } },
                { startDate: { lte: todayStart } },
                { endDate: { not: null } },
                clientRecordCompletionTabWhere("active", branchId, todayStart, ruleStartDate),
                ...excludeLatch,
            ]);
        case SERVICE_STATUS.COMPLETED:
            if (latchedClientIds.length) {
                return {
                    OR: [
                        withNonManualStatus([latch, { bookingConfirmedAt: { not: null }, startDate: { not: null }, endDate: { not: null } }]),
                        clientListTabWhere(tab, branchId, todayStart, ruleStartDate),
                    ],
                };
            }
            return withNonManualStatus([
                { bookingConfirmedAt: { not: null } },
                { startDate: { lte: todayStart } },
                { endDate: { not: null } },
                clientRecordCompletionTabWhere("completed", branchId, todayStart, ruleStartDate),
            ]);
        case "record_incomplete":
            return withNonManualStatus([
                { bookingConfirmedAt: { not: null } },
                { startDate: { lte: todayStart } },
                clientRecordIncompleteWhere(branchId, todayStart, ruleStartDate),
                ...excludeLatch,
            ]);
        case SERVICE_STATUS.TERMINATED:
        case SERVICE_STATUS.REPLACEMENT_REQUESTED:
            return { serviceStatus: tab };
    }
}

export function buildClientListWhere(
    branchid: string,
    search?: string,
    tab: ClientListTab = "all",
    todayStart = getClientListDateRanges().todayStart,
    latchedClientIds: readonly number[] = [],
): Prisma.clientWhereInput {
    const normalizedSearch = search?.trim();
    const where: Prisma.clientWhereInput = {
        branchId: branchid,
        // A deleted client with retained history is a tombstone: it never appears in a list.
        deletedAt: null,
        ...(normalizedSearch
            ? {
                OR: [
                    { name: { contains: normalizedSearch, mode: "insensitive" as const } },
                    { address: { contains: normalizedSearch, mode: "insensitive" as const } },
                    { phone: { contains: normalizedSearch, mode: "insensitive" as const } },
                ],
            }
            : {}),
    };

    if (tab !== "all") {
        where.AND = [clientListTabWhere(tab, branchid, todayStart, SERVICE_RECORD_COMPLETION_RULE_START_DATE, latchedClientIds)];
    }

    return where;
}

export type ClientDeleteOutcome = "deleted" | "tombstoned";

export interface InitialClientSchedule {
    primaryEmployeeId: number;
    secondaryEmployeeId: number | null;
    workAddress: string;
    startDate: Date;
    endDate: Date;
}

export interface ClientWithInitialSchedule {
    client: ClientEntity;
    scheduleId: number;
}

/** Lean, observed projection evidence; no answers, signatures, tokens or documents. */
export interface ServiceRecordAlertCandidate {
    rank?: number | null;
    babyCount?: number | null;
    /** Saved name of this active case in a confirmed multiple birth, for internal display. */
    babyName?: string | null;
    legacyName?: string | null;
    source: Pick<ServiceRecordEditSource,
        "caseId" | "caseVersion" | "requiredSessionCount" | "startDate" | "endDate"
        | "plannedSessions" | "assignments" | "client"> & {
        sessions: Array<Pick<ServiceRecordEditSourceDay,
            "sessionIndex" | "serviceDate" | "scheduleId" | "employeeId" | "ambiguous">>;
    };
    /** Effective UI indexes (caseSessionIndex ?? sessionIndex), including drafts and legacy rows without a case link. */
    assignmentSessions: Array<{ scheduleId: number; sessionIndex: number; serviceDate: string }>;
}

export type DashboardDueCandidate = Pick<ClientEntity,
    "id" | "startDate" | "endDate" | "serviceStatus" | "bookingConfirmedAt"
    | "allowSaturdayService" | "allowSundayService" | "allowHolidayService">;

export interface IClientRepository {
    /** Branch-owned, non-deleted clients and their lean service-record schedule evidence. */
    findServiceRecordAlertCandidates(branchId: string): Promise<ServiceRecordAlertCandidate[]>;
    /** Branch-scoped suffix prefilter; callers must compare normalized phones exactly. */
    findPhoneMatches(branchId: string, phoneSuffixes: string[]): Promise<ClientPhoneMatch[]>;
    findById(branchid: string, id: number): Promise<ClientEntity | null>;
    /**
     * Lock one branch-owned client row for an approval-bound mutation or
     * external-effect staging operation. The lock and all work performed with
     * the returned entity must share the supplied transaction.
     */
    findByIdForUpdate(
        branchid: string,
        id: number,
        transaction: Prisma.TransactionClient,
    ): Promise<ClientEntity | null>;
    findAll(branchid: string): Promise<ClientEntity[]>;
    findAllPaginated(
        branchid: string,
        page: number,
        limit: number,
        search?: string,
        tab?: ClientListTab,
        now?: Date,
        /** Restricts the page to these clients, on top of the search and the tab. */
        clientIds?: readonly number[],
    ): Promise<ClientListPage>;
    findByIds(branchid: string, ids: number[]): Promise<ClientEntity[]>;
    /** Lean branch candidates with a start or end on or after Korean today. */
    findDashboardDueCandidates(branchid: string, now: Date): Promise<DashboardDueCandidate[]>;
    getListSummary?(branchid: string, search?: string): Promise<ClientListSummary>;
    /** A prelocked owner snapshot restricts creation; it never permits an authority write. */
    create(branchid: string, client: ClientEntity, transaction?: Prisma.TransactionClient, prelockedAuthorityOwnerIds?: readonly number[]): Promise<ClientEntity>;
    createWithInitialSchedule(
        branchid: string,
        client: ClientEntity,
        schedule: InitialClientSchedule,
        transaction?: Prisma.TransactionClient,
        prelockedAuthorityOwnerIds?: readonly number[],
    ): Promise<ClientWithInitialSchedule>;
    update(
        branchid: string,
        client: ClientEntity,
        transaction?: Prisma.TransactionClient,
    ): Promise<ClientEntity>;
    /**
     * Apply a date-derived status only when the branch-owned row still has the
     * status observed by the caller. A stale result is benign and must not be
     * retried with the stale value.
     */
    updateServiceStatusIfCurrent(
        branchid: string,
        id: number,
        expectedServiceStatus: string | null,
        newServiceStatus: ServiceStatusType,
    ): Promise<AutomaticServiceStatusUpdateResult>;
    /**
     * Compare the approval target while holding the row lock, then apply the
     * update before releasing that lock. A null result means the target version
     * no longer matches; callers must not fall back to an unlocked update.
     */
    updateIfTargetVersion(
        branchid: string,
        id: number,
        expectedTargetVersion: string,
        updates: Partial<{
            name: string;
            address: string | null;
            phone: string | null;
            type: string | null;
            duration: number | null;
            fullPrice: string | null;
            grant: string | null;
            actualPrice: string | null;
            startDate: Date | null;
            endDate: Date | null;
            careCenter: boolean | null;
            voucherClient: boolean;
            birthday: string | null;
            dueDate: Date | null;
            birthDate: Date | null;
            serviceStatus: string | null;
            breastPump: boolean;
            eDocId: string | null;
            areaId: string | null;
        }>,
        calendar: KrBusinessDayCalendar,
        transaction?: Prisma.TransactionClient,
    ): Promise<ClientEntity | null>;
    /**
     * `deleted`: no history, the row is gone. `tombstoned`: history exists, so the row
     * stays with `deletedAt` set, open assignments ended and pending messages canceled.
     * A client that is already tombstoned or absent throws `ScopedDeleteNotFoundError`.
     */
    delete(branchid: string, id: number): Promise<ClientDeleteOutcome>;

    // Date-based queries for scheduler (P3)
    /**
     * Find clients whose service starts on a specific date
     * Used for contract reminders (3-day, 1-day before)
     */
    findByStartDate(branchid: string, date: Date): Promise<ClientEntity[]>;

    /**
     * Find clients whose service ends on a specific date
     * Used for survey requests
     */
    findByEndDate(branchid: string, date: Date): Promise<ClientEntity[]>;

    /**
     * Find clients created on a specific date (for payment reminders)
     * Used to send payment reminders X days after registration
     */
    findByCreatedDate(branchid: string, date: Date): Promise<ClientEntity[]>;

    /**
     * Find clients whose service starts within the next N days (inclusive), counted on the
     * Korean calendar. Used for daily summary notifications and `/clients/filtered`.
     */
    findStartingWithinDays(branchid: string, days: number, now?: Date): Promise<ClientEntity[]>;

    /**
     * Find clients whose service ends within the next N days (inclusive), counted on the
     * Korean calendar. Used for daily summary notifications and `/clients/filtered`.
     */
    findEndingWithinDays(branchid: string, days: number, now?: Date): Promise<ClientEntity[]>;

    /**
     * Find clients whose service starts within the next N days (Korean calendar, inclusive) and
     * whose CURRENT contract (the dashboard's latest-contract rule, not the `eDocId` pin) is
     * alive but not completed.
     */
    findWithIncompleteContractsStartingWithinDays(
        branchid: string,
        days: number,
        now?: Date,
    ): Promise<ClientEntity[]>;

    /**
     * Find exactly the clients the dashboard counts as `contractsNotSent` and whose list row
     * carries the "발송 필요" badge: same effective service status, same current-contract
     * lookup, same business-day send window. A live 040/045 contract is not "not sent".
     */
    findWithoutContractSentStartingWithinDays(
        branchid: string,
        calendar: KrBusinessDayCalendar,
        now?: Date,
    ): Promise<ClientEntity[]>;

    /**
     * Find a client in the branch whose phone, normalized to bare digits, equals
     * the given normalized phone. Used to dedupe (reuse existing) on create.
     */
    findByPhone(branchid: string, normalizedPhone: string): Promise<ClientEntity | null>;

    /**
     * Batch id -> name lookup for display purposes only (e.g. cross-referencing a
     * schedule row). Not filtered on any lifecycle state, so a historical row
     * still resolves a name.
     *
     * Required (not optional): `schedules.list` depends on it to resolve client
     * names, and an optional method here let a missing implementation degrade
     * silently to nulls with nothing failing. Every implementer (`SbClientRepository`,
     * `MockClientRepository`) already provides it.
     */
    findNamesByIds(branchid: string, ids: number[]): Promise<Array<{ id: number; name: string }>>;
}

export const CLIENT_REPOSITORY = "CLIENT_REPOSITORY";

export interface ClientPhoneMatch {
    id: number;
    branchId: string | null;
    name: string;
    phone: string | null;
    birthday: string | null;
}
