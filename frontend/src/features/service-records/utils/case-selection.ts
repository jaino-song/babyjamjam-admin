import { serviceRecordBabyLabel } from "@babyjamjam/shared/constants/service-record-display";
import type { AdminServiceRecordCaseSummary, ServiceRecordCase } from "@babyjamjam/shared/types/service-record";

export { serviceRecordCaseLabel } from "@babyjamjam/shared/constants/service-record-display";

/** An authoritative header may explicitly clear a name still present in a list response. */
export function caseSummaryWithSavedHeader(
    summary: AdminServiceRecordCaseSummary,
    record: Pick<ServiceRecordCase, "id" | "header"> | null | undefined,
): AdminServiceRecordCaseSummary {
    if (!activeCaseBabyLabel(summary) || summary.caseId !== record?.id || record.header === undefined) return summary;
    const babyName = record.header === null ? null : record.header.babyName;
    return babyName === undefined ? summary : { ...summary, babyName };
}

export function activeCaseBabyLabel(summary: AdminServiceRecordCaseSummary | undefined): string | null {
    if (typeof summary?.babyId !== "string" || !summary.babyId.trim() || summary.retired !== false) return null;
    return serviceRecordBabyLabel(summary);
}

const BABY_HEADER_FIELD_NAMES = new Map([
    ["babyName", "성명"], ["babyBirth", "출생일자"], ["babyWeight", "몸무게"],
]);

export function serviceRecordHeaderLabel(
    key: string, fallback: string, babyLabel?: string | null, weightUnit = false,
): string {
    const field = BABY_HEADER_FIELD_NAMES.get(key);
    if (!babyLabel || !field) return fallback;
    return `${babyLabel} ${field}${key === "babyWeight" && weightUnit ? " (kg)" : ""}`;
}

export function withServiceRecordCase(path: string, caseId?: string): string {
    return caseId === undefined ? path : `${path}?caseId=${encodeURIComponent(caseId)}`;
}

export function serviceRecordEditorPath(clientId: string | number, caseId?: string): string {
    return withServiceRecordCase(`/service-record-admin/${encodeURIComponent(String(clientId))}`, caseId);
}

export function serviceRecordEditorApiPath(clientId: string, caseId?: string): string {
    return withServiceRecordCase(`/api/admin/service-records/client/${encodeURIComponent(clientId)}/editor`, caseId);
}
