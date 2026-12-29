import type { service_record_day } from "@prisma/client";
import type { MissingSessionAuditRow } from "infrastructure/database/repositories/admin-service-record-missing-session.repository";
import { z } from "zod";

const insertion = z.object({
    action: z.enum(["insert", "undo"]),
    dayId: z.string(),
    serviceDate: z.iso.date(),
    employeeId: z.number().int().nullable(),
});

// Match the immutable day ID, never a position that another insertion can reuse.
export function insertedBlanks(newestFirst: readonly MissingSessionAuditRow[]) {
    const active = new Map<string, z.infer<typeof insertion>>();
    for (const event of [...newestFirst].reverse()) {
        const parsed = insertion.safeParse(event.afterPayload);
        if (!parsed.success) continue;
        const detail = parsed.data;
        if (detail.action === "undo") active.delete(detail.dayId);
        else active.set(detail.dayId, detail);
    }
    return active;
}

export function blankPermissions(
    active: ReturnType<typeof insertedBlanks>,
    day: service_record_day,
    owner: { employeeId: number; scheduleId: number },
) {
    const insertion = active.get(day.id);
    if (!insertion || insertion.serviceDate !== day.serviceDate.toISOString().slice(0, 10)
        || day.locked || day.submittedAt || day.clientSignature !== null || day.clientSignedAt
        || day.etcService !== null || day.notes !== null || day.momApproval !== null
        || day.paymentConfirmed || day.periodMismatchKeptAt
        || !day.answers || typeof day.answers !== "object" || Array.isArray(day.answers)
        || Object.keys(day.answers).length) return {};
    return {
        insertedBlank: true,
        canRemoveBlank: insertion.employeeId === owner.employeeId
            && day.employeeId === owner.employeeId && day.scheduleId === owner.scheduleId,
    };
}
