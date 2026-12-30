import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";

import {
    CONTRACT_END_DATE_SYNC_JOB_KIND,
    CONTRACT_END_DATE_SYNC_REQUEST_PREFIX,
} from "domain/entities/eformsign-document-job.entity";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";
import { resolveReviewStageStatusCode } from "domain/utils/eformsign-status-code";

const isoDate = (value: Date | string | null | undefined): string | null =>
    value ? new Date(value).toISOString().slice(0, 10) : null;

/**
 * Queues the write of a changed client end date into the client's signed contract. Call it
 * after the end date is written, inside the same transaction: the job commits or rolls back
 * with the change. Nothing is queued when the date did not move or the client's current
 * contract is not at the review step; a completion writes the end date by itself.
 *
 * A job reads the date when it runs, so a job that still waits is reused and made due now. One
 * that already runs may have read the old date, so the change gets its own job behind it.
 */
export async function enqueueContractEndDateSync(
    tx: Prisma.TransactionClient,
    { branchId, clientId, previousEndDate }: {
        branchId: string;
        clientId: number;
        previousEndDate: Date | string | null | undefined;
    },
): Promise<void> {
    const client = await tx.client.findFirst({
        where: { id: clientId, branchId, deletedAt: null },
        select: { endDate: true, eDocId: true },
    });
    const endDate = isoDate(client?.endDate);
    if (!client?.eDocId || !endDate || endDate === isoDate(previousEndDate)) return;

    const document = await tx.eformsign_doc.findFirst({
        where: {
            documentId: client.eDocId, branchId, clientId,
            documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT, voidedAt: null,
        },
        select: { statusType: true, stepType: true },
    });
    if (!document || resolveReviewStageStatusCode(document.statusType, document.stepType) !== "070") return;

    // `documentId: null` is a guard, not data. A worker released before this job kind takes any
    // `finalize_document` row for a completion, which cannot be undone; it refuses a payload
    // whose documentId is present but not a string. This matters on a rollback.
    const payload = JSON.stringify({ kind: CONTRACT_END_DATE_SYNC_JOB_KIND, documentId: null });
    const requestPrefix = `${CONTRACT_END_DATE_SYNC_REQUEST_PREFIX}${client.eDocId}:`;
    // The update locks the waiting row, so the worker cannot claim it before this commit.
    const reused = await tx.$executeRaw(Prisma.sql`
        UPDATE "eformsign_document_job"
        SET next_attempt_at = LEAST(next_attempt_at, now()), updated_at = now()
        WHERE branch_id = ${branchId}::uuid AND document_id = ${client.eDocId}
          AND starts_with(request_key, ${requestPrefix}) AND status = 'queued'
    `);
    if (reused > 0) return;
    await tx.$executeRaw(Prisma.sql`
        INSERT INTO "eformsign_document_job" (
            branch_id, client_id, document_id, job_type, source, request_key,
            payload, payload_fingerprint, progress_step
        ) VALUES (
            ${branchId}::uuid, ${clientId}, ${client.eDocId}, 'finalize_document', 'staff',
            ${`${requestPrefix}${randomUUID()}`}, ${payload}::jsonb,
            ${createHash("sha256").update(payload).digest("hex")}, 'queued'
        )
    `);
}
