import { serviceRecordBabyLabel, serviceRecordCaseLabel } from "@babyjamjam/shared/constants/service-record-display";
import type { ServiceRecordOverview } from "@babyjamjam/shared/types/service-record";
import { legacyServiceRecordLinkAssignment, serviceRecordHouseholdResetPlan } from "@babyjamjam/shared/utils";

export function serviceRecordHouseholdResetScope(overview: ServiceRecordOverview) {
    const plan = serviceRecordHouseholdResetPlan(overview);
    const cases = new Map(overview.cases?.map((record) => [record.caseId, record]));
    const groups = plan.requests.map(({ scheduleId, request }) => {
        if (!("members" in request)) {
            const employee = legacyServiceRecordLinkAssignment(overview)?.employee;
            return { scheduleId, request, employeeId: employee?.id };
        }
        const records = request.members.map(({ caseId }) => cases.get(caseId));
        const employeeId = request.employeeId;
        const employee = overview.assignments.find((assignment) => assignment.employee.id === employeeId
            && assignment.scheduleId === scheduleId && !assignment.replaced)?.employee
            ?? records.flatMap((record) => record?.assignees ?? []).find(({ id }) => id === employeeId);

        const babies = records.flatMap((record) => record ? [{
            caseId: record.caseId,
            babyId: record.babyId,
            label: serviceRecordBabyLabel(record) ?? serviceRecordCaseLabel(record),
            rank: record.rank,
        }] : []).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
        return {
            scheduleId,
            request: {
                employeeId,
                members: [...request.members].sort((a, b) => a.caseId.localeCompare(b.caseId)),
            },
            employeeLabel: employee?.name || `관리사 (${employeeId})`,
            babies,
        };
    }).sort((a, b) => a.scheduleId - b.scheduleId
        || ("employeeId" in a.request ? a.request.employeeId : 0) - ("employeeId" in b.request ? b.request.employeeId : 0));

    return { plan, groups, key: JSON.stringify(groups) };
}

export type ServiceRecordHouseholdResetScope = ReturnType<typeof serviceRecordHouseholdResetScope>;
