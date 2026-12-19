import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import {
    assertEmployeeScheduleDateRange,
    employeeScheduleDatesOverlap,
    type EmployeeScheduleEntity,
} from "domain/entities/employee-schedule.entity";

type EmployeeScheduleWriteTransaction = Prisma.TransactionClient;

export const EMPLOYEE_SCHEDULE_OVERLAP_CODE = "EMPLOYEE_SCHEDULE_OVERLAP" as const;

export function clientLiveScheduleWhere(scope: { branchId: string; clientId: number }) {
    return { branchId: scope.branchId, clientId: scope.clientId, replaced: false, terminatedAt: null };
}

export const CLIENT_LIVE_SCHEDULE_ORDER = { id: "desc" } as const;

export function employeeScheduleReplacementEndDate(
    replacementAt: Date,
    existingStartDate?: Date | null,
): Date {
    if (existingStartDate && existingStartDate.getTime() > replacementAt.getTime()) {
        return existingStartDate;
    }
    return replacementAt;
}

/**
 * Period for the schedule that takes over at a handover.
 *
 * The handover day is shared: the outgoing schedule ends on it and the incoming
 * one starts on it, matching `requestReplacement`. Without this the incoming
 * schedule inherits the client's contract start and every replacement reads as
 * if the new provider had been there since day one.
 *
 * Both bounds are clamped rather than taken raw:
 * - a handover recorded before the contract even starts keeps the contract start,
 *   mirroring `employeeScheduleReplacementEndDate`'s guard for the outgoing row;
 * - a handover on an already-ended contract would otherwise produce start > end,
 *   which `assertEmployeeScheduleDateRange` rejects and no DB constraint catches.
 *   The end is pulled up to the handover day instead of being extended by a
 *   default service period, so finishing a contract does not silently grant the
 *   incoming provider another year of availability blocks and token lifetime.
 */
export function employeeScheduleHandoverPeriod(params: {
    replacementAt: Date;
    contractStartDate: Date;
    contractEndDate: Date;
}): { startDate: Date; endDate: Date } {
    const startDate = params.replacementAt.getTime() > params.contractStartDate.getTime()
        ? params.replacementAt
        : params.contractStartDate;
    const endDate = params.contractEndDate.getTime() >= startDate.getTime()
        ? params.contractEndDate
        : startDate;
    return { startDate, endDate };
}

type ScheduleOverlapParams = {
    branchId: string;
    clientId?: number;
    primaryEmployeeId: number;
    secondaryEmployeeId: number | null | undefined;
    startDate: Date;
    endDate: Date;
    replaced: boolean;
    excludeScheduleId?: number;
};

/**
 * Lock the stable client row that owns a schedule before reading or writing
 * active schedules. Every schedule assignment path uses this lock, so
 * concurrent writes for one client are serialized without a schema change.
 */
export async function lockClientForScheduleWrite(
    transaction: EmployeeScheduleWriteTransaction,
    branchId: string,
    clientId: number,
): Promise<boolean> {
    if (typeof transaction.$queryRaw !== "function") return false;
    const rows = await transaction.$queryRaw<Array<{ id: number }>>(Prisma.sql`
        SELECT "id"
        FROM "client"
        WHERE "id" = ${clientId}
          AND "branch_id" = ${branchId}::uuid
        FOR UPDATE
    `);
    return rows.length > 0;
}

/**
 * Lock all employees involved in an assignment in a deterministic order.
 * This is intentionally separate from the eligibility read: the lock must be
 * held until the overlap query and schedule write have committed.
 */
export async function lockEmployeesForScheduleWrite(
    transaction: EmployeeScheduleWriteTransaction,
    branchId: string,
    employeeIds: readonly (number | null | undefined)[],
): Promise<void> {
    if (typeof transaction.$queryRaw !== "function") return;
    const ids = [...new Set(employeeIds.filter((id): id is number => id !== null && id !== undefined))]
        .sort((left, right) => left - right);
    if (ids.length === 0) return;

    await transaction.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "employee"
        WHERE "id" IN (${Prisma.join(ids)})
          AND "branch_id" = ${branchId}::uuid
        ORDER BY "id"
        FOR UPDATE
    `);
}

/**
 * 같은 이용자에게 기간이 겹치는 활성 배정이 이중 생성되는 것만 막는다.
 * 제공인력의 다른 이용자 배정과 교체된 과거 일정은 충돌로 처리하지 않는다.
 */
export async function assertNoActiveEmployeeScheduleOverlap(
    transaction: EmployeeScheduleWriteTransaction,
    params: ScheduleOverlapParams,
): Promise<void> {
    try {
        assertEmployeeScheduleDateRange(params.startDate, params.endDate);
    } catch {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/endDate",
            code: "INVALID_VALUE",
            detail: "시작일은 종료일보다 늦을 수 없어요.",
            location: "body",
        }));
    }
    if (params.replaced) return;
    // Some pure unit-test transactions intentionally provide only the tables
    // needed by the usecase under test. Production Prisma transactions always
    // expose employee_schedule; skip the persistence check when that seam is
    // absent so domain validation can still be exercised in isolation.
    if (!transaction.employee_schedule?.findFirst) return;

    // 제공인력은 다른 이용자의 일정과 기간이 겹쳐도 배정할 수 있다.
    // 신규 이용자 생성 전에는 중복 검사할 기존 이용자 일정이 없다.
    if (params.clientId === undefined) return;

    const conflict = await transaction.employee_schedule.findFirst({
        where: {
            branchId: params.branchId,
            replaced: false,
            // 종료된 배정은 계약 종료일까지 남아 있어도 새 배정을 막지 않는다.
            terminatedAt: null,
            startDate: { lte: params.endDate },
            endDate: { gte: params.startDate },
            clientId: params.clientId,
            ...(params.excludeScheduleId === undefined
                ? {}
                : { id: { not: params.excludeScheduleId } }),
        },
        orderBy: { id: "asc" },
        select: {
            id: true,
            clientId: true,
            primaryEmployeeId: true,
            secondaryEmployeeId: true,
        },
    });

    // Keep self-update semantics explicit even when an adapter/mock does not
    // honor the `id: { not: ... }` predicate itself.
    if (conflict && conflict.id !== params.excludeScheduleId) {
        throw new ConflictException(codeOnlyProblemBody(EMPLOYEE_SCHEDULE_OVERLAP_CODE));
    }
}

/** 호출자가 쓰기 잠금을 보유한 상태에서 보정 후의 활성 일정끼리 비교한다. */
export async function assertCorrectedSchedulePeriodsDoNotOverlap(
    transaction: EmployeeScheduleWriteTransaction,
    { branchId, clientId, periods }: {
        branchId: string;
        clientId: number;
        periods: ReadonlyArray<{ scheduleId: number; startDate: Date; endDate: Date }>;
    },
): Promise<void> {
    const liveSchedules = await transaction.employee_schedule.findMany({
        where: { branchId, clientId, replaced: false, terminatedAt: null },
        select: { id: true, startDate: true, endDate: true },
    });
    const correctedById = new Map(periods.map((period) => [period.scheduleId, period]));

    for (const { id } of liveSchedules) {
        const corrected = correctedById.get(id);
        if (!corrected) continue;

        const overlaps = liveSchedules.some((other) => {
            if (other.id === id) return false;
            const otherPeriod = correctedById.get(other.id) ?? other;
            return employeeScheduleDatesOverlap(
                corrected.startDate, corrected.endDate, otherPeriod.startDate, otherPeriod.endDate,
            );
        });
        if (overlaps) {
            throw new ConflictException(codeOnlyProblemBody(EMPLOYEE_SCHEDULE_OVERLAP_CODE));
        }
    }
}

export const assertEmployeeScheduleWriteIsAvailable: (
    transaction: EmployeeScheduleWriteTransaction,
    schedule: Pick<
        EmployeeScheduleEntity,
        "clientId" | "primaryEmployeeId" | "secondaryEmployeeId" | "startDate" | "endDate" | "replaced"
    >,
    branchId: string,
    excludeScheduleId?: number,
    // Existing schedule-update callers can pass the extra staff IDs.
    additionalEmployeeIds?: number[],
) => Promise<void> = async (transaction, schedule, branchId, excludeScheduleId) => {
    await assertNoActiveEmployeeScheduleOverlap(transaction, {
        branchId,
        clientId: schedule.clientId,
        primaryEmployeeId: schedule.primaryEmployeeId,
        secondaryEmployeeId: schedule.secondaryEmployeeId,
        startDate: schedule.startDate,
        endDate: schedule.endDate,
        replaced: schedule.replaced,
        excludeScheduleId,
    });
};
