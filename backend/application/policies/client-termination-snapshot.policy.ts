// Settlement must compare the latest snapshot before closing superseded markers'
// schedules in the same transaction. Closing an allocation ends its owners.
import { normalizeKoreanWon } from "domain/value-objects/money.vo";

interface TerminationSnapshotClient {
    startDate: string | null;
    endDate: string | null;
    duration: number | null;
    fullPrice: string | null;
    grant: string | null;
    actualPrice: string | null;
    originalDuration: number | null;
    originalFullPrice: string | null;
    originalGrant: string | null;
    originalActualPrice: string | null;
}

interface TerminationSnapshotSchedule {
    id: number;
    primaryEmployeeId: number;
    secondaryEmployeeId: number | null;
    teamSlotEmployeeIds: number[];
    ownerAssignments: string[];
}

export interface ClientTerminationSnapshot {
    client: TerminationSnapshotClient;
    schedules: TerminationSnapshotSchedule[];
}

type ClientRow = Omit<TerminationSnapshotClient, "startDate" | "endDate"> & {
    startDate: Date | null;
    endDate: Date | null;
};

type ScheduleRow = Pick<TerminationSnapshotSchedule, "id" | "primaryEmployeeId" | "secondaryEmployeeId"> & {
    recordTeamSlots: readonly { employeeId: number }[];
    recordBabyAssignments: readonly { babyId: string; employeeId: number }[];
};

export function buildTerminationSnapshot(
    clientRow: ClientRow,
    schedules: readonly ScheduleRow[],
): ClientTerminationSnapshot {
    return {
        client: {
            startDate: clientRow.startDate?.toISOString().slice(0, 10) ?? null,
            endDate: clientRow.endDate?.toISOString().slice(0, 10) ?? null,
            duration: clientRow.duration,
            fullPrice: normalizeKoreanWon(clientRow.fullPrice?.trim() || null),
            grant: normalizeKoreanWon(clientRow.grant?.trim() || null),
            actualPrice: normalizeKoreanWon(clientRow.actualPrice?.trim() || null),
            originalDuration: clientRow.originalDuration,
            originalFullPrice: normalizeKoreanWon(clientRow.originalFullPrice?.trim() || null),
            originalGrant: normalizeKoreanWon(clientRow.originalGrant?.trim() || null),
            originalActualPrice: normalizeKoreanWon(clientRow.originalActualPrice?.trim() || null),
        },
        schedules: schedules.map(({ id, primaryEmployeeId, secondaryEmployeeId, recordTeamSlots, recordBabyAssignments }) => ({
            id, primaryEmployeeId, secondaryEmployeeId,
            teamSlotEmployeeIds: recordTeamSlots.map(({ employeeId }) => employeeId).sort((a, b) => a - b),
            ownerAssignments: recordBabyAssignments.map(({ babyId, employeeId }) => `${babyId}:${employeeId}`).sort(),
        })).sort((a, b) => a.id - b.id),
    };
}

function sameList<T>(before: readonly T[], after: readonly T[]): boolean {
    return before.length === after.length && before.every((value, index) => value === after[index]);
}

export function compareTerminationSnapshot(
    snapshot: ClientTerminationSnapshot,
    current: ClientTerminationSnapshot,
): { changed: boolean; differences: string[] } {
    const fields = Object.keys(snapshot.client) as Array<keyof TerminationSnapshotClient>;
    const differences = fields
        .filter((field) => snapshot.client[field] !== current.client[field])
        .map((field) => `client.${field}`);

    const currentById = new Map(current.schedules.map((schedule) => [schedule.id, schedule]));
    for (const before of snapshot.schedules) {
        const after = currentById.get(before.id);
        if (!after) {
            differences.push(`schedules.removed:${before.id}`);
            continue;
        }
        currentById.delete(before.id);
        const path = `schedule:${before.id}`;
        if (before.primaryEmployeeId !== after.primaryEmployeeId) differences.push(`${path}.primaryEmployeeId`);
        if (before.secondaryEmployeeId !== after.secondaryEmployeeId) differences.push(`${path}.secondaryEmployeeId`);
        if (!sameList(before.teamSlotEmployeeIds, after.teamSlotEmployeeIds)) differences.push(`${path}.teamSlots`);
        if (!sameList(before.ownerAssignments, after.ownerAssignments)) differences.push(`${path}.owners`);
    }
    for (const id of currentById.keys()) differences.push(`schedules.added:${id}`);
    return { changed: differences.length > 0, differences };
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function nextTerminationMidnight(terminatedAt: Date): Date {
    const kstDay = Math.floor((terminatedAt.getTime() + KST_OFFSET_MS) / DAY_MS);
    return new Date((kstDay + 1) * DAY_MS - KST_OFFSET_MS);
}
