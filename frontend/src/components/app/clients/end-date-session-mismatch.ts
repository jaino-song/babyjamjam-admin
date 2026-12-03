import type {
    AdminServiceRecordCaseSummary,
    ServiceRecordCase,
    ServiceRecordScheduleProjection,
} from "@babyjamjam/shared/types/service-record";

import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";

type SessionOverview = {
    cases?: readonly Pick<AdminServiceRecordCaseSummary, "caseId" | "retired">[];
    record?: Pick<ServiceRecordCase, "id"> | null;
    scheduleProjection?: ServiceRecordScheduleProjection;
};

type LastPlannedSessionRead = { status: "known"; date: string | null } | { status: "unknown" };

export function getLastPlannedSessionDate(overviews: readonly SessionOverview[]): string | null {
    // 전체 조회의 사례 목록으로 각 제공기록지의 예정일을 연결해요.
    const activeCaseIds = new Set(overviews[0]?.cases?.filter(({ retired }) => !retired).map(({ caseId }) => caseId));
    let latestDate: string | null = null;
    for (const { record, scheduleProjection } of overviews) {
        if (!record || !activeCaseIds.has(record.id) || !scheduleProjection || scheduleProjection.blockingReasons.length) continue;
        let lastEntry: (typeof scheduleProjection.entries)[number] | undefined;
        for (const entry of scheduleProjection.entries) {
            if (!lastEntry || entry.sessionIndex > lastEntry.sessionIndex) lastEntry = entry;
        }
        if (lastEntry && (latestDate === null || lastEntry.serviceDate > latestDate)) {
            latestDate = lastEntry.serviceDate;
        }
    }
    return latestDate;
}

export async function readLastPlannedSessionDate(clientId: number): Promise<LastPlannedSessionRead> {
    try {
        const { data: initial } = await serviceRecordsApi.getClientOverview(clientId);
        const remaining = initial.cases?.filter(({ caseId, retired }) => !retired && caseId !== initial.record?.id) ?? [];
        const overviews = await Promise.all(remaining.map(async ({ caseId }) => {
            const { data } = await serviceRecordsApi.getClientOverview(clientId, caseId);
            return data;
        }));
        return { status: "known", date: getLastPlannedSessionDate([initial, ...overviews]) };
    } catch {
        return { status: "unknown" };
    }
}
