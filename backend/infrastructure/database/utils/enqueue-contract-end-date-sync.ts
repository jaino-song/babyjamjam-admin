import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";

import { selectCurrentContractDocument } from "application/utils/current-contract-document";
import { configuredServiceRecordTemplateIds } from "application/utils/eformsign-document-kind";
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
 * contract is not at the review step; a completion writes the end date by itself. The current
 * contract is the newest one, as at completion: `client.eDocId` can still name an older contract.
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
        select: { endDate: true },
    });
    const endDate = isoDate(client?.endDate);
    if (!endDate || endDate === isoDate(previousEndDate)) return;

    const contracts = await tx.eformsign_doc.findMany({
        where: {
            clientId, serviceRecordCaseId: null,
            OR: [{ documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT }, { documentKind: null }],
        },
        // selectCurrentContractDocument requires this database order.
        orderBy: [{ createdDate: "desc" }, { id: "desc" }],
        select: {
            documentId: true, branchId: true, statusType: true, stepType: true, voidedAt: true,
            documentKind: true, serviceRecordCaseId: true, templateId: true,
        },
    });
    const document = selectCurrentContractDocument(contracts, configuredServiceRecordTemplateIds());
    if (!document || document.branchId !== branchId || document.voidedAt !== null
        || document.documentKind !== EFORMSIGN_DOCUMENT_KIND.CONTRACT
        || resolveReviewStageStatusCode(document.statusType, document.stepType) !== "070") return;
    const { documentId } = document;

    // `documentId: null` is a guard, not data. A worker released before this job kind takes any
    // `finalize_document` row for a completion, which cannot be undone; it refuses a payload
    // whose documentId is present but not a string. This matters on a rollback.
    const payload = JSON.stringify({ kind: CONTRACT_END_DATE_SYNC_JOB_KIND, documentId: null });
    const requestPrefix = `${CONTRACT_END_DATE_SYNC_REQUEST_PREFIX}${documentId}:`;
    // The update locks the waiting row, so the worker cannot claim it before this commit.
    const reused = await tx.$executeRaw(Prisma.sql`
        UPDATE "eformsign_document_job"
        SET next_attempt_at = LEAST(next_attempt_at, now()), updated_at = now()
        WHERE branch_id = ${branchId}::uuid AND document_id = ${documentId}
          AND starts_with(request_key, ${requestPrefix}) AND status = 'queued'
    `);
    if (reused > 0) return;
    await tx.$executeRaw(Prisma.sql`
        INSERT INTO "eformsign_document_job" (
            branch_id, client_id, document_id, job_type, source, request_key,
            payload, payload_fingerprint, progress_step
        ) VALUES (
            ${branchId}::uuid, ${clientId}, ${documentId}, 'finalize_document', 'staff',
            ${`${requestPrefix}${randomUUID()}`}, ${payload}::jsonb,
            ${createHash("sha256").update(payload).digest("hex")}, 'queued'
        )
    `);
}
