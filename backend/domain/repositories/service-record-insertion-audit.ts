export function successfulMissingSessionAuditScope(branchId: string, caseId: string) {
    return {
        branchId,
        targetType: "service_record_case",
        targetId: caseId,
        action: "service_record.missing_session_insert",
        outcome: "success",
    } as const;
}
