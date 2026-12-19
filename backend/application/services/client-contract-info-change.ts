import type { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";
import type { ClientNoteService, ContractInfoSnapshot } from "application/services/client-note.service";
import { findLatestContractSignalsByClientId } from "application/utils/current-contract-document";
import { configuredServiceRecordTemplateIds } from "application/utils/eformsign-document-kind";

export type { ContractInfoSnapshot } from "application/services/client-note.service";

/** The client's contract fields (eformsign prefill) as stored inside the caller's transaction. */
export async function readContractInfoInTransaction(
    transaction: Prisma.TransactionClient,
    clientId: number,
): Promise<ContractInfoSnapshot | null> {
    if (typeof transaction.client?.findUnique !== "function") return null;
    return transaction.client.findUnique({
        where: { id: clientId },
        select: {
            name: true,
            phone: true,
            address: true,
            birthday: true,
            startDate: true,
            endDate: true,
            duration: true,
            fullPrice: true,
            grant: true,
            actualPrice: true,
        },
    });
}

/**
 * A completed contract can no longer change, so an edit to a field the contract
 * holds leaves the two apart. Keep that on a client note for the 정보 불일치 badge.
 */
export async function recordContractInfoChangeInTransaction(
    transaction: Prisma.TransactionClient,
    clientNoteService: ClientNoteService | undefined,
    configService: ConfigService | undefined,
    branchId: string,
    clientId: number,
    before: ContractInfoSnapshot,
    actorUserId: string | null | undefined,
): Promise<void> {
    if (!clientNoteService) return;
    const after = await readContractInfoInTransaction(transaction, clientId);
    if (!after) return;
    const latestContract = (await findLatestContractSignalsByClientId(
        transaction,
        configuredServiceRecordTemplateIds(configService),
        [clientId],
    )).get(clientId);
    await clientNoteService.recordContractInfoChangeInTransaction(transaction, {
        branchId,
        clientId,
        latestContract,
        before,
        after,
        actorUserId,
    });
}
