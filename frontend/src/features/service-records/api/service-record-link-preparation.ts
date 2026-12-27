import { SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "@babyjamjam/shared/message/service-record-links";
import type { PrepareServiceRecordLinkResponse, ServiceRecordLinkTarget } from "@babyjamjam/shared/types/service-record";
import { preparedServiceRecordMembers } from "@babyjamjam/shared/utils";

type ExpectedMember = ServiceRecordLinkTarget & { babyId?: string | null; rank?: number | null };

export function isIndividualServiceRecordLink(url: unknown, token?: string): url is string {
    return typeof url === "string" && /^https?:\/\/[^\s]+$/i.test(url)
        && !url.includes(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)
        && !(token?.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX));
}

export function preparedServiceRecordGroup(
    response: PrepareServiceRecordLinkResponse,
    employeeId: number,
    targets: readonly ExpectedMember[],
) {
    if (response?.kind !== "group" || typeof response.previewContent !== "string"
        || !Array.isArray(response.members) || targets.length !== new Set(targets.map(({ caseId }) => caseId)).size) return;
    if (response.members.some((member) => !member || typeof member.caseId !== "string"
        || typeof member.preparedLinkToken !== "string" || !member.preparedLinkToken.trim()
        || typeof member.serviceRecordUrl !== "string")) return;

    if (response.members.some((member) => {
        const target = targets.find(({ caseId }) => caseId === member.caseId);
        return !target || (target.babyId != null && member.babyId !== target.babyId)
            || (target.rank != null && member.activeRank !== target.rank);
    })) return;
    if (response.version === 2) {
        if (response.members.some(({ babyId }) => typeof babyId !== "string" || !babyId.trim())) return;
    } else if (response.previewContent.includes(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)
        || response.members.some(({ serviceRecordUrl, preparedLinkToken }) =>
            !isIndividualServiceRecordLink(serviceRecordUrl, preparedLinkToken))) return;

    const members = preparedServiceRecordMembers(response, employeeId, targets);
    if (members) return { members, ...(response.version === 2 ? { version: 2 as const } : {}) };
}
