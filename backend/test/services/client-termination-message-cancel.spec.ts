import type { Prisma } from "@prisma/client";
import {
    cancelTerminatedClientAutomaticJobsInTransaction,
    isTerminationCoveredJob,
    selectTerminationCoveredJobsInTransaction,
} from "application/services/client-termination-message-cancel";
import { SERVICE_END_NOTICE_RULE_ID } from "domain/constants/service-end-notice-message";
import { SERVICE_RECORD_LINK_RULE_ID } from "domain/constants/service-record-link-message";

const scope = { branchId: "branch-1", clientId: 7 };
const now = new Date("2026-12-16T00:00:00Z");
const updatedAt = new Date("2026-12-15T00:00:00Z");
const automaticReceipt = {
    ...scope, id: "auto-receipt", ruleId: "rule-receipt", dedupeKey: "receipt:client:7",
    rule: { eventType: "SERVICE_END", recipientType: "CLIENT" },
    status: "pending", employeeScheduleId: null, templateKey: "SERVICE_END_NOTICE",
    client: { serviceStatus: "active", phone: null },
    canceledByUser: false, updatedAt, canceledAt: null as Date | null,
    nextAttemptAt: updatedAt as Date | null, claimToken: "previous-claim" as string | null, cancelReason: null as string | null,
};

function fixtures() {
    const rows = [
        automaticReceipt,
        { ...automaticReceipt, id: "auto-start", ruleId: "rule-start", templateKey: "SERVICE_INFO", dedupeKey: "start:client:7",
            status: "needs_setup", canceledByUser: true, rule: { eventType: "SERVICE_START", recipientType: "CLIENT" } },
        { ...automaticReceipt, id: "auto-survey", ruleId: "rule-survey", templateKey: "SURVEY", dedupeKey: "survey:client:7" },
        { ...automaticReceipt, id: "manual", ruleId: SERVICE_END_NOTICE_RULE_ID,
            dedupeKey: "system:service_end_notice:client:7:manual:70000000-0000-4000-8000-000000000001" },
        { ...automaticReceipt, id: "record-link", ruleId: SERVICE_RECORD_LINK_RULE_ID, templateKey: "SERVICE_RECORD_LINK",
            rule: { eventType: "SERVICE_END", recipientType: "PRIMARY_EMPLOYEE" }, employeeScheduleId: 4 },
        { ...automaticReceipt, id: "other-recipient", rule: { eventType: "SERVICE_START", recipientType: "PRIMARY_EMPLOYEE" } },
        { ...automaticReceipt, id: "schedule-linked", employeeScheduleId: 4 },
        { ...automaticReceipt, id: "created", rule: { eventType: "CLIENT_CREATED", recipientType: "CLIENT" } },
        { ...automaticReceipt, id: "sent", status: "sent" },
        { ...automaticReceipt, id: "other-client", clientId: 8 },
        { ...automaticReceipt, id: "other-branch", branchId: "branch-2" },
    ].map(row => structuredClone(row));
    function selectRows(where: {
        branchId: string; clientId: number; employeeScheduleId: number | null; status: { in: string[] };
        rule: { eventType: { in: string[] }; recipientType: string };
        OR?: Array<{ id: string; ruleId: string; dedupeKey: string }>;
    }) {
        return rows.filter(row => row.branchId === where.branchId && row.clientId === where.clientId
            && row.employeeScheduleId === where.employeeScheduleId && where.status.in.includes(row.status)
            && where.rule.eventType.in.includes(row.rule.eventType) && row.rule.recipientType === where.rule.recipientType
            && (!where.OR || where.OR.some(job => job.id === row.id && job.ruleId === row.ruleId && job.dedupeKey === row.dedupeKey)));
    }
    const jobs = {
        findMany: jest.fn(async ({ where }: { where: Parameters<typeof selectRows>[0] }) =>
            selectRows(where).map(row => structuredClone(row))),
        updateManyAndReturn: jest.fn(async ({ where, data }: {
            where: Parameters<typeof selectRows>[0]; data: Partial<typeof automaticReceipt>;
        }) => selectRows(where).map(row => {
            Object.assign(row, data);
            return { id: row.id };
        })),
    };
    return { tx: { message_trigger_job: jobs } as unknown as Prisma.TransactionClient, jobs, rows };
}

it.each([
    { name: "pending SERVICE_END", changes: {}, matchesWhere: true, covered: true },
    { name: "pending SERVICE_START", changes: { rule: { ...automaticReceipt.rule, eventType: "SERVICE_START" } }, matchesWhere: true, covered: true },
    { name: "needs setup", changes: { status: "needs_setup" }, matchesWhere: true, covered: true },
    { name: "processing", changes: { status: "processing" }, matchesWhere: false, covered: false },
    { name: "employee schedule", changes: { employeeScheduleId: 4 }, matchesWhere: false, covered: false },
    { name: "other event", changes: { rule: { ...automaticReceipt.rule, eventType: "CLIENT_CREATED" } }, matchesWhere: false, covered: false },
    { name: "other recipient", changes: { rule: { ...automaticReceipt.rule, recipientType: "PRIMARY_EMPLOYEE" } }, matchesWhere: false, covered: false },
    { name: "서비스 종료 안내 (수동 발송)", changes: { ruleId: SERVICE_END_NOTICE_RULE_ID,
        dedupeKey: "system:service_end_notice:client:7:manual:70000000-0000-4000-8000-000000000001" }, matchesWhere: true, covered: false },
])("agrees with the B6 SQL selection and manual filter for $name", async ({ changes, matchesWhere, covered }) => {
    const { tx, jobs, rows } = fixtures();
    const row = { ...automaticReceipt, ...changes };
    rows.splice(0, rows.length, row);

    const selected = await selectTerminationCoveredJobsInTransaction(tx, scope);
    const sqlRows = await jobs.findMany.mock.results[0]!.value;
    expect(sqlRows).toHaveLength(matchesWhere ? 1 : 0);
    expect(selected).toHaveLength(covered ? 1 : 0);
    expect(isTerminationCoveredJob(row, row.rule)).toBe(covered);
});

it("selects and cancels the same pending or needs-setup jobs even with no current recipe", async () => {
    const { tx, jobs, rows } = fixtures();
    const before = structuredClone(rows);

    const selected = await selectTerminationCoveredJobsInTransaction(tx, scope);
    const { canceledJobIds } = await cancelTerminatedClientAutomaticJobsInTransaction(tx, scope, now);

    expect(selected.map(({ id }) => id)).toEqual(["auto-receipt", "auto-start", "auto-survey"]);
    expect(selected[0]).toEqual({
        id: automaticReceipt.id, ruleId: automaticReceipt.ruleId, dedupeKey: automaticReceipt.dedupeKey,
        status: "pending", updatedAt,
    });
    expect(canceledJobIds).toEqual(selected.map(({ id }) => id));
    expect(rows).toEqual(before.map(row => canceledJobIds.includes(row.id) ? {
        ...row, status: "canceled", canceledAt: now, nextAttemptAt: null, claimToken: null, cancelReason: "서비스 중단으로 취소",
    } : row));
    expect(jobs.updateManyAndReturn).toHaveBeenCalledTimes(1);
    await expect(cancelTerminatedClientAutomaticJobsInTransaction(tx, scope, now)).resolves.toEqual({ canceledJobIds: [] });
    expect(jobs.updateManyAndReturn).toHaveBeenCalledTimes(1);
});

it("returns only jobs actually canceled when a selected job has already advanced", async () => {
    const { tx, jobs, rows } = fixtures();
    const update = jobs.updateManyAndReturn.getMockImplementation()!;
    jobs.updateManyAndReturn.mockImplementationOnce(async input => {
        rows.find(({ id }) => id === "auto-receipt")!.status = "processing";
        return update(input);
    });

    await expect(cancelTerminatedClientAutomaticJobsInTransaction(tx, scope, now)).resolves.toEqual({
        canceledJobIds: ["auto-start", "auto-survey"],
    });
});
