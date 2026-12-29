import type {
    AdminServiceRecordCaseSummary,
    PrepareServiceRecordLinkResponse,
    ResetServiceRecordLinkRequest,
    ServiceRecordLinkTarget,
    ResetServiceRecordLinkResponse,
    ServiceRecordAssignment,
    ServiceRecordOverview,
} from "../types/service-record";
import { serviceRecordBabyLabel, serviceRecordCaseLabel } from "../constants/service-record-display";
import { hasSingleServiceRecordBundleUrl, serviceRecordBundleResponseToken } from "../message/service-record-links";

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
            || (response.version !== undefined && response.version !== 1)
            || response.employeeId !== request.employeeId || !Array.isArray(response.members) || response.members.length !== 1) return;
        const [member] = response.members;
        if (member?.caseId === expected.caseId && member.assignmentVersion === expected.assignmentVersion) {
            return member.serviceRecordUrl;
        }
    } else if (response.kind !== "group") {
        return response.serviceRecordUrl;
    }
}

/** Resolves display text after serviceRecordResetUrl validates the reset. */
export function serviceRecordResetResultBabyLabel(
    response: ResetServiceRecordLinkResponse,
    record: AdminServiceRecordCaseSummary | undefined,
): string | null {
    if (record?.retired !== false || typeof record.caseId !== "string" || !record.caseId.trim()
        || typeof record.babyId !== "string" || !record.babyId.trim()) return null;
    if (response.kind !== "group" || (response.version !== undefined && response.version !== 1)
        || !Array.isArray(response.members) || response.members.length !== 1) return null;

    const [member] = response.members;
    if (!member || member.caseId !== record.caseId || member.babyId !== record.babyId
        || member.activeRank !== record.rank) return null;
    return serviceRecordBabyLabel(record);
}

interface ServiceRecordResetBabyLabel {
    babyId: string;
    label: string;
}

interface ServiceRecordResetRequest {
    scheduleId: number;
    request: ResetServiceRecordLinkRequest;
    ranksByCaseId?: ReadonlyMap<string, number>;
    labelsByCaseId?: ReadonlyMap<string, ServiceRecordResetBabyLabel>;
}

export interface ServiceRecordHouseholdResetLink {
    activeRank: number;
    url: string;
    label?: string;
    bundleId?: string;
}

export interface ServiceRecordHouseholdResetResult {
    babyCount: number;
    skippedRanks: number[];
    skippedLabels?: string[];
    links: ServiceRecordHouseholdResetLink[];
}

type ServiceRecordHouseholdResetPlan = Omit<ServiceRecordHouseholdResetResult, "links"> & {
    requests: ServiceRecordResetRequest[];
};

function resetRankLabel(rank: number): string {
    return serviceRecordCaseLabel({ rank, legacyName: null });
}

export function serviceRecordHouseholdResetPlan(overview: ServiceRecordOverview): ServiceRecordHouseholdResetPlan {
    const groups = new Map<string, {
        scheduleId: number;
        request: Extract<ResetServiceRecordLinkRequest, { members: unknown }>;
        ranksByCaseId: Map<string, number>;
        labelsByCaseId?: Map<string, ServiceRecordResetBabyLabel>;
    }>();
    const activeCases = (overview.cases ?? []).filter((record) => !record.retired);
    const caseCounts = new Map<string, number>();
    for (const { caseId } of activeCases) {
        caseCounts.set(caseId, (caseCounts.get(caseId) ?? 0) + 1);
    }
    const skipped: { rank: number; label: string | null }[] = [];
    let babyCount = 1;
    for (const record of activeCases) {
        const { caseId, babyId, rank, babyName } = record;
        babyCount = Math.max(babyCount, record.babyCount ?? 1, record.rank ?? 1);
        const label = typeof caseId === "string" && caseId.trim()
            && typeof babyId === "string" && babyId.trim() && caseCounts.get(caseId) === 1
            && typeof babyName === "string" && babyName.trim()
            ? serviceRecordBabyLabel(record) : null;
        const assignment = caseServiceRecordLinkAssignment(record);
        if (!assignment) {
            if (rank != null) skipped.push({ rank, label });
            continue;
        }

        const { scheduleId, employeeId, assignmentVersion } = assignment;
        const key = `${scheduleId}:${employeeId}`;
        const group = groups.get(key) ?? {
            scheduleId,
            request: { employeeId, members: [] },
            ranksByCaseId: new Map<string, number>(),
        };
        group.request.members.push({ caseId, assignmentVersion });
        if (rank != null) group.ranksByCaseId.set(caseId, rank);
        if (label && babyId) {
            group.labelsByCaseId ??= new Map();
            group.labelsByCaseId.set(caseId, { babyId, label });
        }
        groups.set(key, group);
    }

    if (!groups.size) {
        const legacy = legacyServiceRecordLinkAssignment(overview);
        if (legacy) return { requests: [{ scheduleId: legacy.scheduleId, request: {} }], babyCount: 1, skippedRanks: [] };
    }
    skipped.sort((a, b) => a.rank - b.rank);
    return {
        requests: [...groups.values()],
        babyCount,
        skippedRanks: skipped.map(({ rank }) => rank),
        ...(skipped.some(({ label }) => label) && {
            skippedLabels: skipped.map(({ rank, label }) => label ?? resetRankLabel(rank)),
        }),
    };
}

export function serviceRecordHouseholdResetLinks(
    response: ResetServiceRecordLinkResponse,
    request: ResetServiceRecordLinkRequest,
    ranksByCaseId?: ReadonlyMap<string, number>,
    labelsByCaseId?: ReadonlyMap<string, ServiceRecordResetBabyLabel>,
): ServiceRecordHouseholdResetLink[] | undefined {
    if (!response) return;
    if (!("members" in request)) {
        const url = serviceRecordResetUrl(response, request);
        if (url) return [{ activeRank: 1, url }];
        return;
    }
    if (response.kind !== "group" || response.employeeId !== request.employeeId
        || !Array.isArray(response.members) || response.members.length !== request.members.length) return;
    if (response.version === 2) {
        if (!serviceRecordBundleResponseToken(response)) return;
    } else if (response.version !== undefined && response.version !== 1) return;

    const expected = new Map(request.members.map(({ caseId, assignmentVersion }) => [caseId, assignmentVersion]));
    const links: ServiceRecordHouseholdResetLink[] = [];
    for (const member of response.members) {
        if (!member || !expected.has(member.caseId) || expected.get(member.caseId) !== member.assignmentVersion
            || !Number.isSafeInteger(member.activeRank) || member.activeRank < 1
            || typeof member.serviceRecordUrl !== "string" || !member.serviceRecordUrl.trim()) return;
        const expectedRank = ranksByCaseId?.get(member.caseId);
        if (expectedRank !== undefined && member.activeRank !== expectedRank) return;
        expected.delete(member.caseId);
        const baby = labelsByCaseId?.get(member.caseId);
        links.push({
            activeRank: member.activeRank,
            url: member.serviceRecordUrl,
            ...(response.version === 2 && { bundleId: response.bundleId }),
            ...(expectedRank === member.activeRank && baby && baby.babyId === member.babyId && { label: baby.label }),
        });
    }
    if (!links.length || expected.size) return;
    return links.sort((a, b) => a.activeRank - b.activeRank);
}

export async function resetServiceRecordHousehold(
    { requests, babyCount, skippedRanks, skippedLabels }: ServiceRecordHouseholdResetPlan,
    reset: (scheduleId: number, request: ResetServiceRecordLinkRequest) => Promise<ResetServiceRecordLinkResponse>,
): Promise<ServiceRecordHouseholdResetResult> {
    const results = await Promise.allSettled(requests.map(async ({ scheduleId, request, ranksByCaseId, labelsByCaseId }) => {
        const links = serviceRecordHouseholdResetLinks(await reset(scheduleId, request), request, ranksByCaseId, labelsByCaseId);
        if (!links) throw new Error("Unexpected service record reset target");
        return links;
    }));
    const links = results.flatMap((result) => {
        if (result.status === "rejected") throw result.reason;
        return result.value;
    });
    return {
        babyCount,
        skippedRanks,
        links: links.sort((a, b) => a.activeRank - b.activeRank),
        ...(skippedLabels && { skippedLabels }),
    };
}

export function serviceRecordHouseholdResetDisplay(result?: ServiceRecordHouseholdResetResult | null) {
    if (!result || result.babyCount < 2) return;
    type LinkField = { activeRank: number; url: string; label: string; copyLabel: string };
    const links: LinkField[] = [];
    const bundles = new Map<string, LinkField>();
    for (const { activeRank, url, label, bundleId } of result.links) {
        const rankLabel = resetRankLabel(activeRank);
        const bundleKey = bundleId === undefined ? undefined : `${bundleId}:${url}`;
        const bundle = bundleKey === undefined ? undefined : bundles.get(bundleKey);
        if (bundle) {
            bundle.label += `, ${label ?? rankLabel}`;
            bundle.copyLabel += `, ${rankLabel}`;
            continue;
        }
        const field = { activeRank, url, label: label ?? rankLabel, copyLabel: rankLabel };
        if (bundleKey !== undefined) bundles.set(bundleKey, field);
        links.push(field);
    }
    return {
        fields: links.map(({ activeRank, url, label }) => ({ activeRank, url, label })),
        copyText: links.map(({ copyLabel, url }) => `${copyLabel}: ${url}`).join("\n"),
        skippedLabels: (result.skippedLabels ?? result.skippedRanks.map(resetRankLabel)).join(", "),
    };
}


export function preparedServiceRecordMembers(
    response: PrepareServiceRecordLinkResponse,
    employeeId: number,
    targets: readonly ServiceRecordLinkTarget[],
) {
    if (!targets.length || response.kind !== "group" || response.employeeId !== employeeId || !response.previewContent?.trim()
        || !Array.isArray(response.members) || response.members.length !== targets.length) return;
    if (response.version === 2) {
        const token = serviceRecordBundleResponseToken(response);
        const lastMember = response.members[response.members.length - 1];
        if (!token || !lastMember || !Number.isSafeInteger(response.householdBabyCount)
            || response.householdBabyCount < lastMember.activeRank
            || response.buttonUrl !== response.serviceRecordUrl
            || !hasSingleServiceRecordBundleUrl(response.previewContent, response.serviceRecordUrl)
            || response.members.some(({ preparedLinkToken }) => preparedLinkToken !== token)) return;
    } else {
        if (response.version !== undefined && response.version !== 1) return;
        const caseIds = new Set(response.members.map(({ caseId }) => caseId));
        const urls = new Set(response.members.map(({ serviceRecordUrl }) => serviceRecordUrl));
        const tokens = new Set(response.members.map(({ preparedLinkToken }) => preparedLinkToken));
        if ([caseIds, urls, tokens].some((values) => values.size !== targets.length)) return;
    }
    if (!response.members.every((member) => Boolean(member.preparedLinkToken && member.serviceRecordUrl)
        && response.previewContent.includes(member.serviceRecordUrl)
        && targets.some(({ caseId, assignmentVersion }) =>
            member.caseId === caseId && member.assignmentVersion === assignmentVersion))) return;
    return response.members.map(({ caseId, assignmentVersion, preparedLinkToken }) => ({
        caseId, assignmentVersion, preparedLinkToken,
    }));
}
