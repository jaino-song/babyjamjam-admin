import { PrismaClient } from "@prisma/client";

import { isContractEndDateSyncJob, isContractJob } from "domain/entities/eformsign-document-job.entity";
import { PrismaService } from "infrastructure/database/prisma.service";
import { SbEformsignDocumentJobRepository } from "infrastructure/database/repositories/sb.eformsign-document-job.repository";
import { enqueueContractEndDateSync } from "infrastructure/database/utils/enqueue-contract-end-date-sync";

// Runs with the other throwaway-database specs of Backend CI.
const describeReal = process.env["STATE_INTEGRITY_REAL_DB"] === "1" ? describe : describe.skip;
const THROWAWAY_URL = /^postgresql:\/\/[A-Za-z0-9_.-]+@(localhost|127\.0\.0\.1)(:\d+)?\/[A-Za-z0-9_]*throwaway[A-Za-z0-9_]*$/;
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

describeReal("contract end date sync queue (real PostgreSQL)", () => {
    let prisma: PrismaClient;
    let branchId: string;
    let clientId: number;
    const documentId = `throwaway-end-date-sync-${Date.now()}`;

    beforeAll(async () => {
        const url = process.env["DATABASE_URL"];
        if (!url || url !== process.env["DIRECT_URL"] || !THROWAWAY_URL.test(url)) {
            throw new Error("Refusing real-DB spec: DATABASE_URL and DIRECT_URL must match a local throwaway database");
        }
        prisma = new PrismaClient();
        await prisma.$connect();
        branchId = (await prisma.branch.create({ data: { name: "sync", slug: documentId } })).id;
        clientId = (await prisma.client.create({
            data: { branchId, name: "테스트", voucherClient: true, startDate: day("2026-12-01"), endDate: day("2026-12-28") },
        })).id;
        await prisma.eformsign_doc.create({ data: {
            branchId, clientId, documentId, documentKind: "contract", statusType: "070", stepType: "06",
            statusDetail: "", stepIndex: "3",
            stepName: "제공기관 확인", stepRecipientType: "", stepRecipientName: "", stepRecipientSms: "",
            createdDate: new Date(), updatedDate: new Date(), expiredDate: new Date("9999-12-31T00:00:00Z"),
        } });
        await prisma.client.update({ where: { id: clientId }, data: { eDocId: documentId } });
    });

    afterAll(async () => {
        if (!prisma) return;
        try {
            await prisma.eformsign_document_job.deleteMany({ where: { branchId } });
            await prisma.client.updateMany({ where: { branchId }, data: { eDocId: null } });
            await prisma.eformsign_doc.deleteMany({ where: { branchId } });
            await prisma.client.deleteMany({ where: { branchId } });
            await prisma.branch.deleteMany({ where: { id: branchId } });
        } finally {
            await prisma.$disconnect();
        }
    });

    beforeEach(async () => {
        await prisma.eformsign_document_job.deleteMany({ where: { branchId } });
        await prisma.eformsign_doc.updateMany({ where: { documentId }, data: { statusType: "070", stepType: "06", voidedAt: null } });
        await prisma.client.update({ where: { id: clientId }, data: { endDate: day("2026-12-28") } });
    });

    const moveEndDate = (from: string, to: string) => prisma.$transaction(async (tx) => {
        await tx.client.update({ where: { id: clientId }, data: { endDate: day(to) } });
        await enqueueContractEndDateSync(tx, { branchId, clientId, previousEndDate: day(from) });
    });
    const jobs = () => prisma.eformsign_document_job.findMany({ where: { branchId }, orderBy: { createdAt: "asc" } });

    it("queues one claimable job per date, apart from contract jobs", async () => {
        await moveEndDate("2026-12-28", "2026-12-26");
        await moveEndDate("2026-12-28", "2026-12-26");
        expect(await jobs()).toHaveLength(1);

        const repository = new SbEformsignDocumentJobRepository(prisma as unknown as PrismaService);
        const [claimed] = await repository.claimDue(1);
        expect(claimed).toMatchObject({
            branchId, clientId, documentId, status: "processing", jobType: "finalize_document", source: "staff",
            // The guard that keeps an older worker from completing the contract.
            payload: { kind: "contract_end_date_sync", documentId: null },
        });
        expect(isContractEndDateSyncJob(claimed!)).toBe(true);
        expect(isContractJob(claimed!)).toBe(false);

        // The date moves again while the first job runs or waits: the new date gets its own job.
        await moveEndDate("2026-12-26", "2026-12-31");
        expect((await jobs()).map(({ status }) => status)).toEqual(["processing", "queued"]);
    });

    it.each([
        ["the date did not move", async () => moveEndDate("2026-12-28", "2026-12-28")],
        ["the customer has not signed", async () => {
            await prisma.eformsign_doc.updateMany({ where: { documentId }, data: { statusType: "060", stepType: "05" } });
            await moveEndDate("2026-12-28", "2026-12-26");
        }],
        ["the contract is complete", async () => {
            await prisma.eformsign_doc.updateMany({ where: { documentId }, data: { statusType: "003", stepType: "00" } });
            await moveEndDate("2026-12-28", "2026-12-26");
        }],
        ["the contract was voided", async () => {
            await prisma.eformsign_doc.updateMany({ where: { documentId }, data: { voidedAt: new Date() } });
            await moveEndDate("2026-12-28", "2026-12-26");
        }],
    ])("queues nothing when %s", async (_name, change) => {
        await change();
        expect(await jobs()).toEqual([]);
    });

    it("rolls back with the date change", async () => {
        await expect(prisma.$transaction(async (tx) => {
            await tx.client.update({ where: { id: clientId }, data: { endDate: day("2026-12-26") } });
            await enqueueContractEndDateSync(tx, { branchId, clientId, previousEndDate: day("2026-12-28") });
            throw new Error("rollback");
        })).rejects.toThrow("rollback");
        expect(await jobs()).toEqual([]);
    });
});
