import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";
import {
    readContractInfoInTransaction,
    recordContractInfoChangeInTransaction,
    type ContractInfoSnapshot,
} from "application/services/client-contract-info-change";
import { ClientNoteService } from "application/services/client-note.service";

const snapshot: ContractInfoSnapshot = {
    name: "QA-고객",
    phone: "01012345678",
    address: "QA-주소",
    birthday: "1990-01-01",
    startDate: new Date("2026-04-03"),
    endDate: new Date("2026-04-30"),
    duration: 20,
    fullPrice: "1000000",
    grant: "0",
    actualPrice: "1000000",
};

const asTransaction = (transaction: Record<string, unknown>) =>
    transaction as unknown as Prisma.TransactionClient;

describe("readContractInfoInTransaction", () => {
    it("selects the ten contract fields for the given client", async () => {
        const transaction = { client: { findUnique: jest.fn().mockResolvedValue(snapshot) } };

        await expect(readContractInfoInTransaction(asTransaction(transaction), 7)).resolves.toEqual(snapshot);
        expect(transaction.client.findUnique).toHaveBeenCalledWith({
            where: { id: 7 },
            select: {
                name: true, phone: true, address: true, birthday: true, startDate: true, endDate: true,
                duration: true, fullPrice: true, grant: true, actualPrice: true,
            },
        });
    });

    it("returns null when the transaction has no client reader", async () => {
        await expect(readContractInfoInTransaction(asTransaction({ client: {} }), 7)).resolves.toBeNull();
    });
});

describe("recordContractInfoChangeInTransaction", () => {
    it("skips the after read when the note service is unavailable", async () => {
        const transaction = { client: { findUnique: jest.fn() } };

        await recordContractInfoChangeInTransaction(asTransaction(transaction), undefined, undefined, "branch-1", 7, snapshot, "user-1");

        expect(transaction.client.findUnique).not.toHaveBeenCalled();
    });

    it("skips contract lookup when the client row is missing", async () => {
        const transaction = {
            client: { findUnique: jest.fn().mockResolvedValue(null) },
            eformsign_doc: { findMany: jest.fn() },
        };
        const service = new ClientNoteService();
        const record = jest.spyOn(service, "recordContractInfoChangeInTransaction");

        await recordContractInfoChangeInTransaction(asTransaction(transaction), service, undefined, "branch-1", 7, snapshot, "user-1");

        expect(transaction.eformsign_doc.findMany).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it("looks up the latest contract while excluding the configured service record template", async () => {
        const after = { ...snapshot, name: "QA-새 이름" };
        const contract = {
            clientId: 7, documentId: "doc-contract", statusType: "003", stepType: null, stepName: null,
            detailPayload: null, permanentPurgeRequestedAt: null, voidedAt: null, documentKind: null, serviceRecordCaseId: null,
        };
        const transaction = {
            client: { findUnique: jest.fn().mockResolvedValue(after) },
            eformsign_doc: { findMany: jest.fn().mockResolvedValue([
                { ...contract, documentId: "doc-record", templateId: "record-template" },
                { ...contract, templateId: "contract-template" },
            ]) },
        };
        const service = new ClientNoteService();
        const record = jest.spyOn(service, "recordContractInfoChangeInTransaction").mockResolvedValue(undefined);
        const config = new ConfigService();
        jest.spyOn(config, "get").mockReturnValue("record-template");

        await recordContractInfoChangeInTransaction(asTransaction(transaction), service, config, "branch-1", 7, snapshot, "user-1");

        expect(transaction.eformsign_doc.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ clientId: { in: [7] } }),
        }));
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(transaction, {
            branchId: "branch-1", clientId: 7, actorUserId: "user-1",
            before: snapshot, after,
            latestContract: {
                documentId: "doc-contract", statusType: "003", stepType: null, stepName: null,
                detailPayload: null, permanentPurgeRequestedAt: null, voidedAt: null,
            },
        });
    });
});
