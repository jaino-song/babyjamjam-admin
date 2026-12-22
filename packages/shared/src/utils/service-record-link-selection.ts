import type {
    AdminServiceRecordCaseSummary,
    PrepareServiceRecordLinkResponse,
    ResetServiceRecordLinkRequest,
    ServiceRecordLinkTarget,
    ResetServiceRecordLinkResponse,
    ServiceRecordAssignment,
    ServiceRecordOverview,
} from "../types/service-record";
import { serviceRecordCaseLabel } from "../constants/service-record-display";

export function legacyServiceRecordLinkAssignment(
    overview: ServiceRecordOverview,
): ServiceRecordAssignment | undefined {
    const { cases = [], legacyLinkAssignment, assignments } = overview;
    if (cases.length > 1 || cases.some(({ retired }) => retired)) return;
    if (legacyLinkAssignment === null) return;
    // A bound historical case needs an explicit scalar target from the
    // server. Older payloads can only infer the legacy unbound target.
    if (cases[0]?.babyId && (!legacyLinkAssignment || cases[0].babyCount !== 1 || cases[0].linkAssignments?.length)) return;

    // Older overviews supported a scalar link for an unambiguous schedule.
    const eligible = assignments.filter(({ replaced, scheduleId, employee }) => !replaced
        && (legacyLinkAssignment === undefined
            || (legacyLinkAssignment.scheduleId === scheduleId && legacyLinkAssignment.employeeId === employee.id)));
    return eligible.length === 1 ? eligible[0] : undefined;
}

export function caseServiceRecordLinkAssignment(record: AdminServiceRecordCaseSummary) {
    const assignments = record.linkAssignments;
    if (record.retired || record.babyId === null || !Array.isArray(assignments) || assignments.length !== 1) return;
    const [target] = assignments;
    if (!target || ![target.scheduleId, target.employeeId, target.assignmentVersion]
        .every((value) => Number.isSafeInteger(value) && value > 0)) return;
    return target;
}

export function serviceRecordResetTarget(
    overview: ServiceRecordOverview,
    caseId?: string,
): { scheduleId: number; request: ResetServiceRecordLinkRequest } | undefined {
    const selectedCaseId = caseId ?? overview.record?.id;
    const record = overview.cases?.find((item) => item.caseId === selectedCaseId);
    if (record?.babyId) {
        const target = caseServiceRecordLinkAssignment(record);
        if (target) return {
            scheduleId: target.scheduleId,
            request: {
                employeeId: target.employeeId,
                members: [{ caseId: record.caseId, assignmentVersion: target.assignmentVersion }],
            } satisfies ResetServiceRecordLinkRequest,
        };
    }
    if (caseId && !record) return;
    const legacy = legacyServiceRecordLinkAssignment(overview);
    if (legacy) return { scheduleId: legacy.scheduleId, request: {} };
}

export function serviceRecordResetUrl(response: ResetServiceRecordLinkResponse, request: ResetServiceRecordLinkRequest) {
    if ("members" in request) {
        const [expected] = request.members;
        if (!expected || request.members.length !== 1 || response.kind !== "group"
            || response.employeeId !== request.employeeId || !Array.isArray(response.members) || response.members.length !== 1) return;
        const [member] = response.members;
        if (member?.caseId === expected.caseId && member.assignmentVersion === expected.assignmentVersion) {
            return member.serviceRecordUrl;
        }
    } else if (response.kind !== "group") {
        return response.serviceRecordUrl;
    }
}

interface ServiceRecordResetRequest {
    scheduleId: number;
    request: ResetServiceRecordLinkRequest;
    ranksByCaseId?: ReadonlyMap<string, number>;
}

export interface ServiceRecordHouseholdResetLink {
    activeRank: number;
    url: string;
}

export interface ServiceRecordHouseholdResetResult {
    babyCount: number;
    skippedRanks: number[];
    links: ServiceRecordHouseholdResetLink[];
}

type ServiceRecordHouseholdResetPlan = Omit<ServiceRecordHouseholdResetResult, "links"> & {
    requests: ServiceRecordResetRequest[];
};

export function serviceRecordHouseholdResetPlan(overview: ServiceRecordOverview): ServiceRecordHouseholdResetPlan {
    const groups = new Map<string, {
        scheduleId: number;
        request: Extract<ResetServiceRecordLinkRequest, { members: unknown }>;
        ranksByCaseId: Map<string, number>;
    }>();
    const skippedRanks: number[] = [];
    let babyCount = 1;
    for (const record of overview.cases ?? []) {
        if (record.retired) continue;
        babyCount = Math.max(babyCount, record.babyCount ?? 1, record.rank ?? 1);
        const assignment = caseServiceRecordLinkAssignment(record);
        if (!assignment) {
            if (record.rank != null) skippedRanks.push(record.rank);
            continue;
        }

        const { scheduleId, employeeId, assignmentVersion } = assignment;
        const key = `${scheduleId}:${employeeId}`;
        const group = groups.get(key) ?? {
            scheduleId,
            request: { employeeId, members: [] },
            ranksByCaseId: new Map<string, number>(),
        };
        group.request.members.push({ caseId: record.caseId, assignmentVersion });
        if (record.rank != null) group.ranksByCaseId.set(record.caseId, record.rank);
        groups.set(key, group);
    }

    if (!groups.size) {
        const legacy = legacyServiceRecordLinkAssignment(overview);
        if (legacy) return { requests: [{ scheduleId: legacy.scheduleId, request: {} }], babyCount: 1, skippedRanks: [] };
    }
    return { requests: [...groups.values()], babyCount, skippedRanks: skippedRanks.sort((a, b) => a - b) };
}

export function serviceRecordHouseholdResetLinks(
    response: ResetServiceRecordLinkResponse,
    request: ResetServiceRecordLinkRequest,
    ranksByCaseId?: ReadonlyMap<string, number>,
): ServiceRecordHouseholdResetLink[] | undefined {
    if (!response) return;
    if (!("members" in request)) {
        const url = serviceRecordResetUrl(response, request);
        if (url) return [{ activeRank: 1, url }];
        return;
    }
    if (response.kind !== "group" || response.employeeId !== request.employeeId
        || !Array.isArray(response.members) || response.members.length !== request.members.length) return;

    const expected = new Map(request.members.map(({ caseId, assignmentVersion }) => [caseId, assignmentVersion]));
    const links: ServiceRecordHouseholdResetLink[] = [];
    for (const member of response.members) {
        if (!member || !expected.has(member.caseId) || expected.get(member.caseId) !== member.assignmentVersion
            || !Number.isSafeInteger(member.activeRank) || member.activeRank < 1
            || typeof member.serviceRecordUrl !== "string" || !member.serviceRecordUrl.trim()) return;
        const expectedRank = ranksByCaseId?.get(member.caseId);
        if (expectedRank !== undefined && member.activeRank !== expectedRank) return;
        expected.delete(member.caseId);
        links.push({ activeRank: member.activeRank, url: member.serviceRecordUrl });
    }
    if (!links.length || expected.size) return;
    return links.sort((a, b) => a.activeRank - b.activeRank);
}

export async function resetServiceRecordHousehold(
    { requests, babyCount, skippedRanks }: ServiceRecordHouseholdResetPlan,
    reset: (scheduleId: number, request: ResetServiceRecordLinkRequest) => Promise<ResetServiceRecordLinkResponse>,
): Promise<ServiceRecordHouseholdResetResult> {
    const results = await Promise.allSettled(requests.map(async ({ scheduleId, request, ranksByCaseId }) => {
        const links = serviceRecordHouseholdResetLinks(await reset(scheduleId, request), request, ranksByCaseId);
        if (!links) throw new Error("Unexpected service record reset target");
        return links;
    }));
    const links = results.flatMap((result) => {
        if (result.status === "rejected") throw result.reason;
        return result.value;
    });
    return { babyCount, skippedRanks, links: links.sort((a, b) => a.activeRank - b.activeRank) };
}

export function serviceRecordHouseholdResetDisplay(result?: ServiceRecordHouseholdResetResult | null) {
    if (!result || result.babyCount < 2) return;
    const labelForRank = (rank: number) => serviceRecordCaseLabel({ rank, legacyName: null });
    const fields = result.links.map(({ activeRank, url }) => ({ activeRank, url, label: labelForRank(activeRank) }));
    return {
        fields,
        copyText: fields.map(({ label, url }) => `${label}: ${url}`).join("\n"),
        skippedLabels: result.skippedRanks.map(labelForRank).join(", "),
    };
}


export function preparedServiceRecordMembers(
    response: PrepareServiceRecordLinkResponse,
    employeeId: number,
    targets: readonly ServiceRecordLinkTarget[],
) {
    if (!targets.length || response.kind !== "group" || response.employeeId !== employeeId || !response.previewContent?.trim()
        || !Array.isArray(response.members) || response.members.length !== targets.length) return;
    const caseIds = new Set(response.members.map(({ caseId }) => caseId));
    const urls = new Set(response.members.map(({ serviceRecordUrl }) => serviceRecordUrl));
    const tokens = new Set(response.members.map(({ preparedLinkToken }) => preparedLinkToken));
    if ([caseIds, urls, tokens].some((values) => values.size !== targets.length)) return;
    if (!response.members.every((member) => Boolean(member.preparedLinkToken && member.serviceRecordUrl)
        && response.previewContent.includes(member.serviceRecordUrl)
        && targets.some(({ caseId, assignmentVersion }) =>
            member.caseId === caseId && member.assignmentVersion === assignmentVersion))) return;
    return response.members.map(({ caseId, assignmentVersion, preparedLinkToken }) => ({
        caseId, assignmentVersion, preparedLinkToken,
    }));
}
