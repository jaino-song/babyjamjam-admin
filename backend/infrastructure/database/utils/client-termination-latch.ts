import type { Prisma } from "@prisma/client";
import { z } from "zod";

export const CLIENT_TERMINATION_REQUESTED_ACTION = "client.service_termination_requested";
export const CLIENT_TERMINATION_SETTLED_ACTION = "client.service_termination_settled";
export const CLIENT_TERMINATION_SKIPPED_ACTION = "client.service_termination_skipped";
export const CLIENT_TERMINATION_SETTLE_FAILED_ACTION = "client.service_termination_settle_failed";

const source = "client-termination";
const resolutionActions = {
    settled: CLIENT_TERMINATION_SETTLED_ACTION,
    skipped: CLIENT_TERMINATION_SKIPPED_ACTION,
    settle_failed: CLIENT_TERMINATION_SETTLE_FAILED_ACTION,
} as const;
const finalActions = [CLIENT_TERMINATION_SETTLED_ACTION, CLIENT_TERMINATION_SKIPPED_ACTION];

type LatchDb = Pick<Prisma.TransactionClient, "admin_audit_event">;
type SnapshotDb = Pick<Prisma.TransactionClient, "client" | "employee_schedule">;
type WindowDb = Pick<Prisma.TransactionClient, "employee_schedule">;

export type TerminationScope = { branchId: string; clientId: number };
type ResolutionKind = keyof typeof resolutionActions;
type AuditRow = Prisma.admin_audit_eventGetPayload<object>;

const nullableDate = z.iso.date().nullable();
const nullableInteger = z.int().nullable();
const nullableWon = z.string().regex(/^(0|[1-9]\d*)$/).nullable();
const afterSchema = z.object({
    terminatedAt: z.iso.datetime(),
    closesAt: z.iso.datetime(),
    window: z.object({ scheduleId: z.int(), employeeIds: z.array(z.int()) }).nullable(),
    stampedScheduleIds: z.array(z.int()),
});
const beforeSchema = z.object({
    snapshot: z.object({
        client: z.object({
            startDate: nullableDate,
            endDate: nullableDate,
            duration: nullableInteger,
            fullPrice: nullableWon,
            grant: nullableWon,
            actualPrice: nullableWon,
            originalDuration: nullableInteger,
            originalFullPrice: nullableWon,
            originalGrant: nullableWon,
            originalActualPrice: nullableWon,
        }),
        schedules: z.array(z.object({
            id: z.int(),
            primaryEmployeeId: z.int(),
            secondaryEmployeeId: nullableInteger,
            teamSlotEmployeeIds: z.array(z.int()),
            ownerAssignments: z.array(z.string().regex(/^[^:]+:\d+$/)),
        })),
    }),
    cases: z.array(z.object({ id: z.string(), status: z.string(), version: z.int(), count: nullableInteger })),
});

type RequestedPayload = Omit<z.infer<typeof afterSchema>, "terminatedAt" | "closesAt"> & z.infer<typeof beforeSchema> & {
    actorUserId: string | null;
    terminatedAt: Date;
    closesAt: Date;
};

export type TerminationWindow = RequestedPayload["window"];
export type TerminationRequestedMarker = RequestedPayload & { id: string; createdAt: Date };

export interface TerminationResolutionMarker {
    id: string;
    kind: "settled" | "skipped";
    reason: string | null;
    createdAt: Date;
    beforePayload: Prisma.JsonValue;
    afterPayload: Prisma.JsonValue;
}

export interface TerminationState {
    requested: TerminationRequestedMarker;
    resolution: TerminationResolutionMarker | null;
}

function auditScope({ branchId, clientId }: TerminationScope) {
    return { tenantId: branchId, branchId, targetType: "client", targetId: String(clientId) };
}

export function parseTerminationRequestedMarker(
    row: Pick<AuditRow, "id" | "createdAt" | "actorUserId" | "beforePayload" | "afterPayload">,
): TerminationRequestedMarker | null {
    const before = beforeSchema.safeParse(row.beforePayload);
    const after = afterSchema.safeParse(row.afterPayload);
    if (!before.success || !after.success) return null;
    return {
        id: row.id, createdAt: row.createdAt, actorUserId: row.actorUserId,
        ...before.data,
        ...after.data,
        terminatedAt: new Date(after.data.terminatedAt),
        closesAt: new Date(after.data.closesAt),
    };
}

/** The caller holds the client row lock through this append. */
export async function appendTerminationRequestedMarker(
    tx: LatchDb,
    scope: TerminationScope,
    payload: RequestedPayload,
): Promise<TerminationRequestedMarker> {
    const { actorUserId, terminatedAt, closesAt, window, stampedScheduleIds, snapshot, cases } = payload;
    const row = await tx.admin_audit_event.create({
        data: {
            ...auditScope(scope), action: CLIENT_TERMINATION_REQUESTED_ACTION, source,
            actorUserId, outcome: "requested", createdAt: terminatedAt,
            beforePayload: { snapshot, cases },
            afterPayload: { terminatedAt: terminatedAt.toISOString(), closesAt: closesAt.toISOString(), window, stampedScheduleIds },
        },
    });
    return { id: row.id, createdAt: row.createdAt, ...payload };
}

export async function appendTerminationResolutionMarker(
    tx: LatchDb,
    requested: Pick<TerminationRequestedMarker, "id"> & TerminationScope,
    { kind, reason, actorUserId, createdAt, beforePayload, afterPayload }: {
        kind: ResolutionKind;
        reason: string;
        actorUserId: string | null;
        createdAt?: Date;
        beforePayload?: Prisma.InputJsonValue;
        afterPayload?: Prisma.InputJsonValue;
    },
): Promise<void> {
    await tx.admin_audit_event.create({
        data: {
            ...auditScope(requested), action: resolutionActions[kind], source,
            actorUserId, outcome: kind, reason, correlationId: requested.id, createdAt, beforePayload, afterPayload,
        },
    });
}

export async function readLatestTerminationState(db: LatchDb, scope: TerminationScope): Promise<TerminationState | null> {
    const where = auditScope(scope);
    const row = await db.admin_audit_event.findFirst({
        where: { ...where, action: CLIENT_TERMINATION_REQUESTED_ACTION },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const requested = row && parseTerminationRequestedMarker(row);
    if (!requested) return null;
    const resolution = await db.admin_audit_event.findFirst({
        where: { ...where, action: { in: finalActions }, correlationId: requested.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return {
        requested,
        resolution: resolution && {
            id: resolution.id,
            kind: resolution.action === CLIENT_TERMINATION_SETTLED_ACTION ? "settled" : "skipped",
            reason: resolution.reason,
            createdAt: resolution.createdAt,
            beforePayload: resolution.beforePayload,
            afterPayload: resolution.afterPayload,
        },
    };
}

export async function readOpenTerminationMarkers(db: LatchDb, scope: TerminationScope): Promise<TerminationRequestedMarker[]> {
    const where = auditScope(scope);
    const requests = await db.admin_audit_event.findMany({
        where: { ...where, action: CLIENT_TERMINATION_REQUESTED_ACTION },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if (requests.length === 0) return [];
    const resolutions = await db.admin_audit_event.findMany({
        where: { ...where, action: { in: finalActions }, correlationId: { in: requests.map(({ id }) => id) } },
        select: { correlationId: true },
    });
    const resolved = new Set(resolutions.map(({ correlationId }) => correlationId));
    return requests
        .filter(({ id }) => !resolved.has(id))
        .map(parseTerminationRequestedMarker)
        .filter((request) => request !== null);
}

export function isTerminationPending(state: TerminationState | null): state is TerminationState & { resolution: null } {
    return state !== null && state.resolution === null;
}

export function isRecordWindowOpen(state: TerminationState | null, now: Date): boolean {
    return isTerminationPending(state) && state.requested.window !== null && now < state.requested.closesAt;
}

export async function readTerminationSnapshotSource(db: SnapshotDb, scope: TerminationScope) {
    const { branchId, clientId } = scope;
    const client = await db.client.findFirst({
        where: { id: clientId, branchId, deletedAt: null },
        select: {
            startDate: true, endDate: true, duration: true, fullPrice: true, grant: true, actualPrice: true,
            originalDuration: true, originalFullPrice: true, originalGrant: true, originalActualPrice: true,
        },
    });
    if (!client) return null;
    const schedules = await db.employee_schedule.findMany({
        where: { ...scope, replaced: false },
        orderBy: { id: "asc" },
        select: {
            id: true, primaryEmployeeId: true, secondaryEmployeeId: true, terminatedAt: true,
            recordTeamSlots: { where: { branchId, active: true }, select: { employeeId: true } },
            recordBabyAssignments: {
                where: { branchId, activeOwner: true, endedAt: null },
                select: { babyId: true, employeeId: true },
            },
        },
    });
    return { client, schedules };
}

export function readTerminationWindowSource(db: WindowDb, scope: TerminationScope) {
    const employee = { branchId: true, deletedAt: true, phone: true } as const;
    return db.employee_schedule.findFirst({
        where: { ...scope, replaced: false, terminatedAt: null, client: { branchId: scope.branchId, deletedAt: null } },
        orderBy: { id: "desc" },
        select: {
            id: true,
            primaryEmployeeId: true,
            primaryEmployee: { select: employee },
            recordBabyAssignments: {
                where: {
                    branchId: scope.branchId, activeOwner: true, endedAt: null,
                    baby: { active: true }, teamSlot: { active: true },
                },
                select: {
                    babyId: true, employeeId: true, employee: { select: employee },
                    baby: { select: { recordCase: { select: { finalizedAt: true } } } },
                },
            },
        },
    });
}
