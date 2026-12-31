import { Prisma } from "@prisma/client";

/** Distinct advisory-lock namespace: one writer per branch appends at a time. */
const FAILURE_EVENT_LOCK_NAMESPACE = 240814;

/**
 * Appends one history row for a job that this transaction just moved into an
 * actionable failure state. It runs on the caller's transaction, after the
 * lease/CAS transition, and must be the last write before commit.
 *
 * `eligible` is the popup selector over alias `j`; it is evaluated against the
 * job row as this transaction sees it, so a stale or ineligible transition
 * records nothing. Errors propagate and roll the transition back.
 */
export async function appendDocumentJobFailureEvent(
    tx: Prisma.TransactionClient,
    job: { id: string; branchId: string },
    eligible: Prisma.Sql,
): Promise<void> {
    const [row] = await tx.$queryRaw<Array<{ id: string; branch_id: string; status: string }>>(Prisma.sql`
        SELECT j.id, j.branch_id, j.status FROM "eformsign_document_job" j
        WHERE j.id = ${job.id}::uuid AND j.branch_id = ${job.branchId}::uuid AND ${eligible}
    `);
    if (!row) return;
    // A separate statement: the insert below must read MAX(ordinal) after the lock is held.
    await tx.$executeRaw(Prisma.sql`
        SELECT pg_advisory_xact_lock(${FAILURE_EVENT_LOCK_NAMESPACE}::int, hashtext(${row.branch_id}::text))
    `);
    await tx.$executeRaw(Prisma.sql`
        INSERT INTO "eformsign_document_job_failure_events" (branch_id, job_id, ordinal, status)
        SELECT ${row.branch_id}::uuid, ${row.id}::uuid, COALESCE(MAX(ordinal), 0) + 1, ${row.status}
        FROM "eformsign_document_job_failure_events" WHERE branch_id = ${row.branch_id}::uuid
    `);
}
