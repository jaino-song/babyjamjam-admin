// These business regressions model the explicit legacy/no-authority dependency.
// Real authority SQL and paired writer denials run in eformsign-contract-authority-writers.spec.ts.
jest.mock("infrastructure/database/utils/eformsign-contract-authority", () => ({
    ...jest.requireActual("infrastructure/database/utils/eformsign-contract-authority"),
    discoverAuthorityClientIds: jest.fn().mockResolvedValue([]),
    assertAuthorityPointerWrite: jest.fn().mockResolvedValue(undefined),
    assertNoUnresolvedAuthorityForDocuments: jest.fn().mockResolvedValue(undefined),
}));

import type { eformsign_doc } from "@prisma/client";
import { EformsignDocMapper } from "infrastructure/database/mapper/eformsign-doc.mapper";
import { SbEformsignDocRepository } from "infrastructure/database/repositories/sb.eformsign-doc.repository";
import { PrismaService } from "infrastructure/database/prisma.service";
import {
    EFORMSIGN_COMPLETED_STATUS_STORAGE_VALUES,
    UNASSIGNED_FORWARD_STATUS_CODES_AFTER_REVIEW_STAGE,
    UNASSIGNED_REVIEW_STAGE_STATUS_CODES,
    UNASSIGNED_REVIEW_STAGE_STATUS_STORAGE_VALUES,
    UNASSIGNED_TERMINAL_STATUS_CODES,
} from "domain/constants/eformsign-doc-status.constants";
import { EformsignDocEntity } from "domain/entities/eformsign-doc.entity";
import {
    EformsignDocMappingError,
    EformsignDocOwnershipConflictError,
    EformsignDocStaleUpdateError,
} from "domain/repositories/eformsign-doc.repository.interface";

describe("SbEformsignDocRepository", () => {
    const pendingColumnError = Object.assign(
        new Error("The column `eformsign_doc.document_kind` does not exist"),
        {
            code: "P2022",
            meta: { column: "eformsign_doc.document_kind" },
        },
    );
    const pendingColumnWithoutFieldError = Object.assign(
        new Error("[PrismaException] Code: P2022, Field: N/A"),
        { code: "P2022" },
    );

    const legacyRow = {
        id: 1,
        documentId: "doc-1",
        createdDate: new Date("2026-07-01T00:00:00.000Z"),
        updatedDate: new Date("2026-07-01T00:00:00.000Z"),
        statusType: "050",
        statusDetail: "완료",
        stepType: "05",
        stepIndex: "1",
        stepName: "이용자",
        stepRecipientType: "05",
        stepRecipientName: "정다라",
        stepRecipientSms: "01000006621",
        expiredDate: new Date("2026-08-01T00:00:00.000Z"),
        expired: false,
        clientId: 55,
    };

    const createEntity = () =>
        EformsignDocEntity.reconstitute({
            ...legacyRow,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
            documentName: null,
            documentNumber: null,
        });

    const createMockPrismaEformsignDoc = () => ({
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
        findUnique: jest.fn(),
        upsert: jest.fn(),
        // Used to tell a refused-as-stale write apart from one refused for ownership.
        count: jest.fn().mockResolvedValue(0),
    });

    let eformsignDocModel: ReturnType<typeof createMockPrismaEformsignDoc>;
    let repository: SbEformsignDocRepository;
    let userModel: { findMany: jest.Mock };
    let serviceRecordCaseModel: { findMany: jest.Mock };
    let adminAuditEventModel: { findMany: jest.Mock };

    beforeEach(() => {
        eformsignDocModel = createMockPrismaEformsignDoc();
        userModel = { findMany: jest.fn() };
        serviceRecordCaseModel = { findMany: jest.fn().mockResolvedValue([]) };
        adminAuditEventModel = { findMany: jest.fn().mockResolvedValue([]) };
        repository = new SbEformsignDocRepository({
            eformsign_doc: eformsignDocModel,
            user: userModel,
            service_record_case: serviceRecordCaseModel,
            admin_audit_event: adminAuditEventModel,
        } as unknown as PrismaService);
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    it("findVoidCandidate uses the exact branch-scoped projection and includes purge pending", async () => {
        const row = { documentId: "doc-1", permanentPurgeRequestedAt: new Date() };
        eformsignDocModel.findFirst.mockResolvedValue(row);
        await expect(repository.findVoidCandidate("branch-1", "doc-1")).resolves.toBe(row);
        expect(eformsignDocModel.findFirst).toHaveBeenCalledWith({
            where: { documentId: "doc-1", branchId: "branch-1" },
            select: {
                documentId: true, clientId: true, documentKind: true, serviceRecordCaseId: true,
                statusType: true, stepType: true, stepName: true, voidedAt: true, permanentPurgeRequestedAt: true,
            },
        });
    });
    it.each(["branch-2", null])("findVoidCandidate cannot return a row owned by %s", async (branchId) => {
        const row = { documentId: "doc-1", branchId };
        eformsignDocModel.findFirst.mockImplementation(async ({ where }) =>
            row.documentId === where.documentId && row.branchId === where.branchId ? row : null);
        await expect(repository.findVoidCandidate("branch-1", "doc-1")).resolves.toBeNull();
        expect(eformsignDocModel.findFirst).toHaveBeenCalledTimes(1);
        expect(eformsignDocModel.findUnique).not.toHaveBeenCalled();
    });
    it("findVoidCandidate requires voided_at without a deploy-window fallback", async () => {
        const error = Object.assign(new Error("column voided_at missing"), { code: "P2022" });
        eformsignDocModel.findFirst.mockRejectedValue(error);
        await expect(repository.findVoidCandidate("branch-1", "doc-1")).rejects.toBe(error);
        expect(eformsignDocModel.findFirst).toHaveBeenCalledTimes(1);
    });

    it("findVoidedByNames queries distinct ids once and selects only id and name", async () => {
        userModel.findMany.mockResolvedValue([
            { id: "actor-1", name: "담당자" },
            { id: "actor-2", name: null },
        ]);

        const names = await repository.findVoidedByNames(["actor-1", "actor-1", "actor-2", "missing"]);

        expect(userModel.findMany).toHaveBeenCalledTimes(1);
        expect(userModel.findMany).toHaveBeenCalledWith({
            where: { id: { in: ["actor-1", "actor-2", "missing"] } },
            select: { id: true, name: true },
        });
        expect(names).toEqual(new Map([["actor-1", "담당자"], ["actor-2", null]]));
        expect(names.has("missing")).toBe(false);
    });

    it("findVoidedByNames returns an empty map without querying for empty input", async () => {
        await expect(repository.findVoidedByNames([])).resolves.toEqual(new Map());
        expect(userModel.findMany).not.toHaveBeenCalled();
    });

    describe("markVoided (BJJ-439 D3: serialised with phone-link pointer writers through the client row lock)", () => {
        const branchId = "44444444-4444-4444-4444-444444444444";
        const voidedAt = new Date("2026-10-14T00:00:00Z");

        /**
         * A transaction double that answers by SQL shape and records the order of every statement,
         * so a mock cannot pass without the client lock (and write) coming before the document lock.
         */
        function voidTransaction(options: {
            peek: Array<{ clientId: number | null }>;
            locked?: Array<{ clientId: number | null }>;
            lockedClients?: Array<{ id: number }>;
            count?: number;
        }) {
            const order: string[] = [];
            const $queryRaw = jest.fn().mockImplementation(async (query: { strings: string[] }) => {
                const sql = query.strings.join(" ");
                if (/FROM client\b/.test(sql)) {
                    order.push("CLIENT_LOCK");
                    expect(sql).toContain("FOR UPDATE");
                    return options.lockedClients ?? [{ id: 55 }];
                }
                if (/FROM eformsign_doc\b/.test(sql) && sql.includes("FOR UPDATE")) {
                    order.push("DOCUMENT_LOCK");
                    expect(sql).toContain("voided_at IS NULL");
                    expect(sql).toContain("permanent_purge_requested_at IS NULL");
                    return options.locked ?? [{ clientId: 55 }];
                }
                if (/FROM eformsign_doc\b/.test(sql)) {
                    order.push("PEEK");
                    expect(sql).toContain("voided_at IS NULL");
                    expect(sql).toContain("permanent_purge_requested_at IS NULL");
                    return options.peek;
                }
                throw new Error(`unexpected query: ${sql}`);
            });
            const $executeRaw = jest.fn().mockImplementation(async (query: { strings: string[] }) => {
                order.push(`EXECUTE ${query.strings.join(" ").replace(/\s+/g, " ").trim()}`);
                return 1;
            });
            const updateMany = jest.fn().mockImplementation(async () => {
                order.push("DOCUMENT_WRITE");
                return { count: options.count ?? 1 };
            });
            return { $queryRaw, $executeRaw, eformsign_doc: { updateMany }, order };
        }

        function repositoryFor(transactions: Array<ReturnType<typeof voidTransaction>>) {
            const queue = [...transactions];
            const $transaction = jest.fn(async (callback: (tx: unknown) => unknown) => {
                const next = queue.length > 1 ? queue.shift()! : queue[0]!;
                return callback(next);
            });
            return {
                $transaction,
                repository: new SbEformsignDocRepository({
                    eformsign_doc: eformsignDocModel,
                    $transaction,
                } as unknown as PrismaService),
            };
        }

        it("locks the client row, writes it with no value change, then locks the document and voids it", async () => {
            const transaction = voidTransaction({ peek: [{ clientId: 55 }] });
            const { repository: repo, $transaction } = repositoryFor([transaction]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(true);

            expect($transaction).toHaveBeenCalledTimes(1);
            expect(transaction.order).toEqual([
                "PEEK",
                "CLIENT_LOCK",
                expect.stringMatching(/^EXECUTE UPDATE client SET e_doc_id = e_doc_id WHERE id =/),
                "DOCUMENT_LOCK",
                "DOCUMENT_WRITE",
            ]);
            expect(transaction.eformsign_doc.updateMany).toHaveBeenCalledWith({
                where: { documentId: "doc-1", branchId, voidedAt: null, permanentPurgeRequestedAt: null },
                data: { voidedAt, voidedBy: "actor" },
            });
            // The client lock and write target the owner that was read, nothing else.
            expect(transaction.$queryRaw.mock.calls[1]![0].values).toContain(55);
            expect(transaction.$executeRaw.mock.calls[0]![0].values).toContain(55);
            expect(eformsignDocModel.updateMany).not.toHaveBeenCalled();
        });

        it.each([
            ["already voided or purge-requested (no row passes the unlocked read)", []],
            ["without an owner", [{ clientId: null }]],
        ])("returns false and locks nothing when the document is %s", async (_label, peek) => {
            const transaction = voidTransaction({ peek });
            const { repository: repo } = repositoryFor([transaction]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(false);

            expect(transaction.order).toEqual(["PEEK"]);
            expect(transaction.$executeRaw).not.toHaveBeenCalled();
            expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
        });

        it("returns false and writes nothing when the document was voided or purge-requested before its lock", async () => {
            const transaction = voidTransaction({ peek: [{ clientId: 55 }], locked: [] });
            const { repository: repo } = repositoryFor([transaction]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(false);

            expect(transaction.order).toEqual(["PEEK", "CLIENT_LOCK", expect.stringMatching(/^EXECUTE/), "DOCUMENT_LOCK"]);
            expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
        });

        it("rolls back and retries with the new owner when the peeked owner row is gone (reassigned, then deleted)", async () => {
            // The vendor cancel already happened: a vanished observed owner is an owner change, not a refusal.
            const vanished = voidTransaction({ peek: [{ clientId: 55 }], lockedClients: [] });
            const settled = voidTransaction({
                peek: [{ clientId: 77 }], locked: [{ clientId: 77 }], lockedClients: [{ id: 77 }],
            });
            const { repository: repo, $transaction } = repositoryFor([vanished, settled]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(true);

            expect($transaction).toHaveBeenCalledTimes(2);
            expect(vanished.order).toEqual(["PEEK", "CLIENT_LOCK"]);
            expect(vanished.$executeRaw).not.toHaveBeenCalled();
            expect(vanished.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(settled.$queryRaw.mock.calls[1]![0].values).toContain(77);
            expect(settled.eformsign_doc.updateMany).toHaveBeenCalledTimes(1);
        });

        it("returns false only when the re-peek after a vanished owner finds no owner", async () => {
            const vanished = voidTransaction({ peek: [{ clientId: 55 }], lockedClients: [] });
            const unowned = voidTransaction({ peek: [{ clientId: null }] });
            const { repository: repo, $transaction } = repositoryFor([vanished, unowned]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(false);

            expect($transaction).toHaveBeenCalledTimes(2);
            expect(vanished.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(unowned.eformsign_doc.updateMany).not.toHaveBeenCalled();
        });

        it("gives up with false after the bounded number of vanished owners", async () => {
            const vanished = voidTransaction({ peek: [{ clientId: 55 }], lockedClients: [] });
            const { repository: repo, $transaction } = repositoryFor([vanished]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(false);

            expect($transaction).toHaveBeenCalledTimes(3);
            expect(vanished.eformsign_doc.updateMany).not.toHaveBeenCalled();
        });

        it("returns false when the update matches no row", async () => {
            const transaction = voidTransaction({ peek: [{ clientId: 55 }], count: 0 });
            const { repository: repo } = repositoryFor([transaction]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(false);
        });

        it("rolls back and retries with the new owner when the owner moved between the read and the lock", async () => {
            // Attempt 1 read owner 55 but the locked row belongs to 77; attempt 2 sees 77 throughout.
            const moved = voidTransaction({ peek: [{ clientId: 55 }], locked: [{ clientId: 77 }] });
            const settled = voidTransaction({
                peek: [{ clientId: 77 }], locked: [{ clientId: 77 }], lockedClients: [{ id: 77 }],
            });
            const { repository: repo, $transaction } = repositoryFor([moved, settled]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(true);

            expect($transaction).toHaveBeenCalledTimes(2);
            expect(moved.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(settled.$queryRaw.mock.calls[1]![0].values).toContain(77);
            expect(settled.eformsign_doc.updateMany).toHaveBeenCalledTimes(1);
        });

        it("returns false and writes nothing when the owner is cleared under the lock", async () => {
            // The retry reads no owner and refuses; the first attempt wrote nothing to the document.
            const cleared = voidTransaction({ peek: [{ clientId: 55 }], locked: [{ clientId: null }] });
            const gone = voidTransaction({ peek: [{ clientId: null }] });
            const { repository: repo, $transaction } = repositoryFor([cleared, gone]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(false);

            expect($transaction).toHaveBeenCalledTimes(2);
            expect(cleared.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(gone.eformsign_doc.updateMany).not.toHaveBeenCalled();
        });

        it("gives up with false after the bounded number of owner changes", async () => {
            const forever = voidTransaction({ peek: [{ clientId: 55 }], locked: [{ clientId: 77 }] });
            const { repository: repo, $transaction } = repositoryFor([forever]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).resolves.toBe(false);

            expect($transaction).toHaveBeenCalledTimes(3);
            expect(forever.eformsign_doc.updateMany).not.toHaveBeenCalled();
        });

        it("rejects a database failure without any compatibility retry", async () => {
            const error = Object.assign(new Error("column voided_at does not exist"), { code: "P2010", meta: { code: "42703" } });
            const transaction = voidTransaction({ peek: [{ clientId: 55 }] });
            transaction.$queryRaw.mockRejectedValue(error);
            const { repository: repo, $transaction } = repositoryFor([transaction]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).rejects.toBe(error);

            expect($transaction).toHaveBeenCalledTimes(1);
            expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
        });

        it("rejects a failing audit-column write without any compatibility retry", async () => {
            const error = Object.assign(new Error("column voided_at does not exist"), { code: "P2022", meta: { column: "voided_at" } });
            const transaction = voidTransaction({ peek: [{ clientId: 55 }] });
            transaction.eformsign_doc.updateMany.mockRejectedValue(error);
            const { repository: repo, $transaction } = repositoryFor([transaction]);

            await expect(repo.markVoided(branchId, "doc-1", voidedAt, "actor")).rejects.toBe(error);

            expect($transaction).toHaveBeenCalledTimes(1);
            expect(transaction.eformsign_doc.updateMany).toHaveBeenCalledTimes(1);
        });
    });

    it("retries client document reads with legacy columns when classification columns are pending", async () => {
        eformsignDocModel.findMany
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce([legacyRow]);

        const result = await repository.findByClientId("branch-1", 55);

        expect(eformsignDocModel.findMany).toHaveBeenNthCalledWith(1, {
            where: {
                clientId: 55,
                branchId: "branch-1",
                permanentPurgeRequestedAt: null,
            },
            select: expect.objectContaining({
                documentId: true,
                documentKind: true,
                templateId: true,
            }),
        });
        expect(eformsignDocModel.findMany.mock.calls[0][0].select)
            .not.toHaveProperty("detailPayload");
        // The retry drops `permanentPurgeRequestedAt: null` from the filter. A predicate
        // naming a column the database does not have fails whatever is selected, so
        // narrowing the select alone left the retry failing exactly like the first
        // attempt. Dropping an "is null" test for a non-existent column changes nothing:
        // with no column, no row can carry a value.
        expect(eformsignDocModel.findMany).toHaveBeenNthCalledWith(2, {
            where: {
                clientId: 55,
                branchId: "branch-1",
            },
            select: expect.objectContaining({
                documentId: true,
                statusType: true,
                clientId: true,
            }),
        });
        const retryArgs = eformsignDocModel.findMany.mock.calls[1][0];
        expect(retryArgs.select).not.toHaveProperty("documentKind");
        expect(result).toHaveLength(1);
        const [doc] = result;
        expect(doc!.documentId).toBe("doc-1");
        expect(doc!.documentKind).toBeNull();
    });

    it("does not load detail JSON or PDF relations for list-domain reads", async () => {
        eformsignDocModel.findMany.mockResolvedValue([{
            ...legacyRow,
            documentKind: null,
            employeeScheduleId: null,
            templateId: "template-1",
            documentName: "계약서",
            documentNumber: "DOC-1",
            templateName: "표준 계약서",
            customerName: "김고객",
            creatorName: "담당자",
            lastEditorName: "담당자",
            stepRecipientTypes: "02,06",
        }]);

        await expect(repository.findAll("branch-1")).resolves.toHaveLength(1);

        expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                branchId: "branch-1",
                permanentPurgeRequestedAt: null,
            },
        }));
        const select = eformsignDocModel.findMany.mock.calls[0][0].select;
        expect(select).not.toHaveProperty("detailPayload");
        expect(select).not.toHaveProperty("files");
        expect(select).not.toHaveProperty("syncError");
    });

    describe("findClientDocumentStateRows", () => {
        it("reads the branch's live clients only, newest first, keeping voided and purge-requested rows", async () => {
            const rows = [{ documentId: "doc-1", clientId: 7 }, { documentId: "doc-2", clientId: null }];
            eformsignDocModel.findMany.mockResolvedValueOnce(rows);

            await expect(repository.findClientDocumentStateRows("branch-1")).resolves.toEqual([rows[0]]);

            const query = eformsignDocModel.findMany.mock.calls[0][0];
            expect(query.where).toEqual({
                branchId: "branch-1",
                client: { is: { branchId: "branch-1", deletedAt: null } },
            });
            expect(query.orderBy).toEqual([{ createdDate: "desc" }, { id: "desc" }]);
            expect(query.select).not.toHaveProperty("detailPayload");
        });
    });

    describe("findContractCandidatesByClientId", () => {
        it.each([null, new Date("2026-10-13")])("carries voidedAt=%s without filtering or fallback", async (voidedAt) => {
            const rows = [{ id: 1, documentId: "doc-1", voidedAt }];
            eformsignDocModel.findMany.mockResolvedValue(rows);
            await expect(repository.findContractCandidatesByClientId(55)).resolves.toEqual(rows);
            expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ voidedAt: true }) }));
        });
        it("asks the database for newest-first order (createdDate desc, id desc) at full precision", async () => {
            eformsignDocModel.findMany.mockResolvedValueOnce([]);

            await repository.findContractCandidatesByClientId(55);

            expect(eformsignDocModel.findMany.mock.calls[0][0].orderBy).toEqual([
                { createdDate: "desc" },
                { id: "desc" },
            ]);
        });

        it("reads the same row set as the client summary: no branch, purge or sync-state filter", async () => {
            const rows = [{ id: 3, documentId: "doc-3", branchId: null, clientId: 55,
                permanentPurgeRequestedAt: new Date("2026-07-01T00:00:00Z") }];
            eformsignDocModel.findMany.mockResolvedValueOnce(rows);

            const result = await repository.findContractCandidatesByClientId(55);

            expect(result).toBe(rows);
            expect(eformsignDocModel.findMany).toHaveBeenCalledTimes(1);
            expect(eformsignDocModel.findMany).toHaveBeenCalledWith({
                where: {
                    clientId: 55,
                    serviceRecordCaseId: null,
                    OR: [
                        { documentKind: "contract" },
                        { documentKind: null },
                    ],
                },
                // Ranked by the database at timestamptz(6) precision; the selection rule keeps this order.
                orderBy: [
                    { createdDate: "desc" },
                    { id: "desc" },
                ],
                select: {
                    id: true,
                    documentId: true,
                    branchId: true,
                    clientId: true,
                    documentKind: true,
                    serviceRecordCaseId: true,
                    templateId: true,
                    createdDate: true,
                    statusType: true,
                    stepType: true,
                    stepName: true,
                    permanentPurgeRequestedAt: true,
                    voidedAt: true,
                },
            });
            const where = eformsignDocModel.findMany.mock.calls[0][0].where;
            expect(where).not.toHaveProperty("permanentPurgeRequestedAt");
            expect(where).not.toHaveProperty("branchId");
        });
    });

    describe("findRecentContracts", () => {
        it.each([null, new Date("2026-10-13")])("exposes voidedAt=%s as a boolean only", async (voidedAt) => {
            eformsignDocModel.findMany.mockResolvedValue([{ ...recentRow(), voidedAt }]);
            const [doc] = await repository.findRecentContracts("branch-1", 10);
            expect(doc).toMatchObject({ isVoided: voidedAt !== null });
            expect(doc).not.toHaveProperty("voidedBy");
            expect(doc).not.toHaveProperty("voidedAt");
            expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ voidedAt: true }) }));
        });
        function recentRow({
            documentId = "doc-1",
            documentName = "계약서",
            clientId = 55,
            statusType = "050",
            statusDetail = "완료",
            stepType = "05",
            stepName = "이용자",
            updatedDate = new Date("2026-09-20T00:00:00.000Z"),
            expired = false,
            voidedAt = null,
            client = { name: "산모" },
        }: Partial<{
            documentId: string;
            documentName: string | null;
            clientId: number | null;
            statusType: string;
            statusDetail: string;
            stepType: string;
            stepName: string;
            updatedDate: Date;
            expired: boolean;
            voidedAt: Date | null;
            client: { name: string } | null;
        }> = {}) {
            // Default *parameters* (not `??`) so an explicit `null` override (e.g. an
            // unassigned document) is not mistaken for "not provided".
            return { documentId, documentName, clientId, statusType, statusDetail, stepType, stepName, updatedDate, expired, voidedAt, client };
        }

        it("scopes to the branch, excludes purged/deleted rows, keeps contract-or-unclassified kinds, orders newest first, and takes the given count", async () => {
            eformsignDocModel.findMany.mockResolvedValue([recentRow()]);

            const result = await repository.findRecentContracts("branch-1", 10);

            expect(eformsignDocModel.findMany).toHaveBeenCalledWith({
                where: {
                    branchId: "branch-1",
                    permanentPurgeRequestedAt: null,
                    statusType: { notIn: ["047", "049", "099"] },
                    OR: [
                        { documentKind: "contract" },
                        { documentKind: null },
                    ],
                },
                orderBy: { updatedDate: "desc" },
                take: 10,
                select: {
                    documentId: true,
                    documentName: true,
                    clientId: true,
                    statusType: true,
                    statusDetail: true,
                    stepType: true,
                    stepName: true,
                    updatedDate: true,
                    expired: true,
                    client: { select: { name: true } },
                    voidedAt: true,
                },
            });
            expect(result).toEqual([{
                documentId: "doc-1",
                documentName: "계약서",
                clientId: 55,
                clientName: "산모",
                statusType: "050",
                statusDetail: "완료",
                stepType: "05",
                stepName: "이용자",
                updatedDate: new Date("2026-09-20T00:00:00.000Z"),
                expired: false,
                isVoided: false,
            }]);
        });

        it("resolves a null client name for an unassigned document without throwing", async () => {
            eformsignDocModel.findMany.mockResolvedValue([recentRow({ clientId: null, client: null })]);

            const [doc] = await repository.findRecentContracts("branch-1", 10);

            expect(doc).toMatchObject({ clientId: null, clientName: null });
        });
    });

    it("review query can be narrowed to one document", async () => {
        eformsignDocModel.findMany.mockResolvedValue([]);

        await repository.findReviewStageContracts("doc-1");

        expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ documentId: "doc-1", documentKind: "contract", voidedAt: null }),
        }));
    });

    it("review query excludes voided rows while keeping live review contracts", async () => {
        eformsignDocModel.findMany.mockImplementation(async ({ where }) => [
            { documentId: "live", statusType: "070", branchId: "branch-1", detailPayload: null, stepRecipientName: "산모", voidedAt: null },
            { documentId: "voided", statusType: "070", branchId: "branch-1", detailPayload: null, stepRecipientName: "산모", voidedAt: new Date() },
        ].filter((doc) => where.voidedAt === undefined || doc.voidedAt === where.voidedAt));
        const docs = await repository.findReviewStageContracts();
        expect(docs.map((doc) => doc.documentId)).toEqual(["live"]);
        expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
            documentKind: "contract",
            AND: [{ OR: [
                { statusType: { in: ["070", "70", "doc_request_reviewer", "060", "60", "doc_request_participant"] } },
                { statusType: { in: ["001", "01", "1", "doc_tempsave"] }, stepType: { in: ["06", "6"] } },
            ] }],
            permanentPurgeRequestedAt: null,
            voidedAt: null,
            OR: [{ clientId: null }, { client: { is: { deletedAt: null } } }],
        } }));
    });

    it("keeps review requests and provider confirmations while excluding customer and unnamed participant steps", async () => {
        eformsignDocModel.findMany.mockResolvedValue([
            { ...legacyRow, documentId: "A", statusType: "070", stepType: "06", stepName: "검토자 1" },
            { ...legacyRow, documentId: "B", statusType: "060", stepType: "05", stepName: "제공기관 확인" },
            { ...legacyRow, documentId: "C", statusType: "060", stepType: "05", stepName: "이용자" },
            { ...legacyRow, documentId: "D", statusType: "060", stepType: "05", stepName: "" },
            { ...legacyRow, documentId: "E", statusType: "doc_request_participant", stepType: "05", stepName: "제공기관 확인" },
            { ...legacyRow, documentId: "F", statusType: "070", stepType: "06", stepName: "" },
            { ...legacyRow, documentId: "G", statusType: "060", stepType: "06", stepName: "이용자" },
            { ...legacyRow, documentId: "H", statusType: "060", stepType: "06", stepName: "" },
        ]);

        const docs = await repository.findReviewStageContracts();

        expect(docs.map((doc) => doc.documentId)).toEqual(["A", "B", "E", "F"]);
    });

    it("keeps a reviewer-step temp save (001/06) in review and drops 001 at any other step", async () => {
        eformsignDocModel.findMany.mockResolvedValue([
            { ...legacyRow, documentId: "saved", statusType: "001", stepType: "06", stepName: "검토자 1" },
            { ...legacyRow, documentId: "draft", statusType: "001", stepType: "00", stepName: "" },
            { ...legacyRow, documentId: "named", statusType: "001", stepType: "05", stepName: "제공기관 확인" },
        ]);

        const docs = await repository.findReviewStageContracts();

        expect(docs.map((doc) => doc.documentId)).toEqual(["saved"]);
        expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({ stepType: true }),
        }));
    });

    describe("review-stage contracts carry the client's record completion", () => {
        const reviewRow = (overrides: Record<string, unknown>) => ({
            ...legacyRow,
            statusType: "070",
            stepType: "06",
            stepName: "검토자 1",
            branchId: "branch-1",
            client: { endDate: new Date("2026-12-10T00:00:00.000Z") },
            ...overrides,
        });

        it("reports an open countable record case as incomplete, with the client's end date", async () => {
            eformsignDocModel.findMany.mockResolvedValue([reviewRow({ documentId: "open", clientId: 55 })]);
            serviceRecordCaseModel.findMany.mockResolvedValue([{ clientId: 55, completedAt: null, status: "COLLECTING" }]);

            const docs = await repository.findReviewStageContracts();

            expect(docs).toMatchObject([
                { documentId: "open", clientEndDate: "2026-12-10", clientRecordCompletion: "incomplete" },
            ]);
            expect(serviceRecordCaseModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ branchId: "branch-1", clientId: { in: [55] } }),
            }));
            expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                select: expect.objectContaining({ clientId: true, client: { select: { endDate: true } } }),
            }));
        });

        it("reports a complete record, a client without a record case, and an unlinked contract", async () => {
            eformsignDocModel.findMany.mockResolvedValue([
                reviewRow({ documentId: "done", clientId: 56 }),
                reviewRow({ documentId: "no-case", clientId: 57 }),
                reviewRow({ documentId: "unlinked", clientId: null, client: null }),
            ]);
            serviceRecordCaseModel.findMany.mockResolvedValue([
                { clientId: 56, completedAt: new Date("2026-12-11T00:00:00.000Z"), status: "COMPLETED" },
            ]);

            const docs = await repository.findReviewStageContracts();

            expect(docs).toMatchObject([
                { documentId: "done", clientRecordCompletion: "complete" },
                { documentId: "no-case", clientRecordCompletion: "none" },
                { documentId: "unlinked", clientEndDate: null, clientRecordCompletion: "none" },
            ]);
        });

        it("reads each branch separately and does not query when no contract has a linked client", async () => {
            eformsignDocModel.findMany.mockResolvedValue([
                reviewRow({ documentId: "a", clientId: 55, branchId: "branch-1" }),
                reviewRow({ documentId: "b", clientId: 70, branchId: "branch-2" }),
                reviewRow({ documentId: "c", clientId: 71, branchId: null }),
            ]);
            serviceRecordCaseModel.findMany.mockImplementation(async ({ where }) =>
                where.branchId === "branch-2" ? [{ clientId: 70, completedAt: null, status: "COLLECTING" }] : []);

            const docs = await repository.findReviewStageContracts();

            expect(docs.map((doc) => [doc.documentId, doc.clientRecordCompletion])).toEqual([
                ["a", "none"],
                ["b", "incomplete"],
                ["c", "none"],
            ]);
            expect(serviceRecordCaseModel.findMany).toHaveBeenCalledTimes(2);

            serviceRecordCaseModel.findMany.mockClear();
            eformsignDocModel.findMany.mockResolvedValue([reviewRow({ clientId: null, client: null })]);
            await repository.findReviewStageContracts();
            expect(serviceRecordCaseModel.findMany).not.toHaveBeenCalled();
        });
    });

    it("marks only the client's current contract, and never promotes an older one over a voided newest", async () => {
        const row = (documentId: string, clientId: number | null) => ({
            ...legacyRow, documentId, clientId, statusType: "070", branchId: null,
            client: clientId === null ? null : { endDate: new Date("2026-12-21T00:00:00.000Z") },
        });
        eformsignDocModel.findMany
            .mockResolvedValueOnce([row("newest", 55), row("older", 55), row("behind-voided", 56), row("unlinked", null)])
            .mockResolvedValueOnce([
                { clientId: 56, documentId: "voided", documentKind: "contract", serviceRecordCaseId: null, templateId: null },
                { clientId: 55, documentId: "newest", documentKind: "contract", serviceRecordCaseId: null, templateId: null },
                { clientId: 55, documentId: "older", documentKind: "contract", serviceRecordCaseId: null, templateId: null },
                { clientId: 56, documentId: "behind-voided", documentKind: "contract", serviceRecordCaseId: null, templateId: null },
            ]);

        const docs = await repository.findReviewStageContracts();

        expect(docs.map((doc) => [doc.documentId, doc.isCurrentContract])).toEqual([
            ["newest", true], ["older", false], ["behind-voided", false], ["unlinked", false],
        ]);
        // The rule needs the database order and must see voided and purge-requested rows.
        expect(eformsignDocModel.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
            where: {
                clientId: { in: [55, 56] },
                serviceRecordCaseId: null,
                OR: [{ documentKind: "contract" }, { documentKind: null }],
            },
            orderBy: [{ createdDate: "desc" }, { id: "desc" }],
        }));
    });

    it("passes through the stored expiry flag on review-stage contracts", async () => {
        eformsignDocModel.findMany.mockResolvedValue([
            { ...legacyRow, documentId: "expired", statusType: "070", expired: true },
            { ...legacyRow, documentId: "live", statusType: "070", expired: false },
        ]);

        const docs = await repository.findReviewStageContracts();

        expect(docs).toMatchObject([
            { documentId: "expired", expired: true },
            { documentId: "live", expired: false },
        ]);
    });

    it("excludes purge-pending rows from the headquarters list", async () => {
        eformsignDocModel.findMany.mockResolvedValue([legacyRow]);

        await expect(repository.findAllForHeadquarters("branch-1")).resolves.toHaveLength(1);

        expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                permanentPurgeRequestedAt: null,
                OR: [
                    { branchId: "branch-1" },
                    { branchId: null },
                ],
            },
        }));
    });

    it("shows completed branch documents only after the mirror is ready", async () => {
        eformsignDocModel.findMany.mockResolvedValue([legacyRow]);

        await expect(repository.findAllVisibleInMirror("branch-1")).resolves.toHaveLength(1);

        const completedStatuses = [...EFORMSIGN_COMPLETED_STATUS_STORAGE_VALUES];
        expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                permanentPurgeRequestedAt: null,
                AND: [
                    { branchId: "branch-1" },
                    {
                        OR: [
                            { statusType: { notIn: completedStatuses } },
                            {
                                statusType: { in: completedStatuses },
                                syncStatus: "ready",
                            },
                        ],
                    },
                ],
            },
        }));
    });

    it("applies the same completed-ready gate to headquarters and unclaimed rows", async () => {
        eformsignDocModel.findMany.mockResolvedValue([legacyRow]);

        await expect(repository.findAllVisibleInMirrorForHeadquarters("branch-1"))
            .resolves.toHaveLength(1);

        const completedStatuses = [...EFORMSIGN_COMPLETED_STATUS_STORAGE_VALUES];
        expect(eformsignDocModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                permanentPurgeRequestedAt: null,
                AND: [
                    {
                        OR: [
                            { branchId: "branch-1" },
                            { branchId: null },
                        ],
                    },
                    {
                        OR: [
                            { statusType: { notIn: completedStatuses } },
                            {
                                statusType: { in: completedStatuses },
                                syncStatus: "ready",
                            },
                        ],
                    },
                ],
            },
        }));
    });

    it.each([
        {
            label: "branch",
            read: (subject: SbEformsignDocRepository) =>
                subject.findAllVisibleInMirror("branch-1"),
            scope: { branchId: "branch-1" },
        },
        {
            label: "headquarters",
            read: (subject: SbEformsignDocRepository) =>
                subject.findAllVisibleInMirrorForHeadquarters("branch-1"),
            scope: {
                OR: [
                    { branchId: "branch-1" },
                    { branchId: null },
                ],
            },
        },
    ])("fails closed for completed $label rows when sync_status is not deployed", async ({
        read,
        scope,
    }) => {
        const missingSyncStatus = Object.assign(
            new Error("The column `eformsign_doc.sync_status` does not exist"),
            {
                code: "P2022",
                meta: { column: "eformsign_doc.sync_status" },
            },
        );
        eformsignDocModel.findMany.mockImplementation(async (query: {
            where?: unknown;
        }) => {
            if (JSON.stringify(query.where).includes("syncStatus")) {
                throw missingSyncStatus;
            }
            return [legacyRow];
        });

        await expect(read(repository)).resolves.toHaveLength(1);

        expect(eformsignDocModel.findMany).toHaveBeenLastCalledWith({
            where: {
                permanentPurgeRequestedAt: null,
                AND: [
                    scope,
                    {
                        statusType: {
                            notIn: [...EFORMSIGN_COMPLETED_STATUS_STORAGE_VALUES],
                        },
                    },
                ],
            },
            select: expect.any(Object),
        });
    });

    it("retries document reads when Prisma reports P2022 without column metadata", async () => {
        eformsignDocModel.findFirst
            .mockRejectedValueOnce(pendingColumnWithoutFieldError)
            .mockResolvedValueOnce(legacyRow);

        const result = await repository.findByDocumentId("branch-1", "doc-1");

        expect(eformsignDocModel.findFirst).toHaveBeenNthCalledWith(1, {
            where: {
                documentId: "doc-1",
                branchId: "branch-1",
                permanentPurgeRequestedAt: null,
            },
        });
        expect(eformsignDocModel.findFirst).toHaveBeenNthCalledWith(2, {
            where: {
                documentId: "doc-1",
                branchId: "branch-1",
            },
            select: expect.objectContaining({
                documentId: true,
                statusType: true,
                clientId: true,
            }),
        });
        expect(result?.documentId).toBe("doc-1");
        expect(result?.documentKind).toBeNull();
    });

    it("uses an explicit ownership-only lookup for a pending permanent-purge retry", async () => {
        eformsignDocModel.findFirst.mockResolvedValue(legacyRow);

        await repository.findByDocumentIdIncludingPurgePending("branch-1", "doc-1");

        expect(eformsignDocModel.findFirst).toHaveBeenCalledWith({
            where: { documentId: "doc-1", branchId: "branch-1" },
        });
    });

    it("reconstitutes an orphaned document with a null clientId", async () => {
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            clientId: null,
            documentKind: "service_record_snapshot",
            employeeScheduleId: null,
            templateId: "template-1",
        });

        const result = await repository.findByDocumentId("branch-1", "doc-1");

        expect(result?.clientId).toBeNull();
        expect(result?.documentKind).toBe("service_record_snapshot");
    });

    describe("findByDocumentIdUnscoped", () => {
        const fullRow: eformsign_doc = {
            ...legacyRow,
            branchId: "branch-1",
            documentKind: "contract",
            employeeScheduleId: 7,
            templateId: "template-1",
            documentName: "테스트 문서",
            documentNumber: "DOC-001",
            templateName: "테스트 템플릿",
            customerName: "테스트 고객",
            customerPhone: null,
            creatorName: "테스트 생성자",
            lastEditorName: "테스트 편집자",
            stepRecipientTypes: "05,06",
            autoRegisteredClient: false,
            serviceRecordCaseId: null,
            revisionId: null,
            snapshotVersion: null,
            snapshotChunkIndex: null,
            detailPayload: { content: "synthetic detail" },
            detailSourceUpdatedDate: null,
            detailSyncedAt: null,
            syncStatus: "pending",
            syncError: null,
            syncErrorAt: null,
            permanentPurgeRequestedAt: null,
            voidedAt: new Date("2026-07-02T00:00:00.000Z"),
            voidedBy: "actor-1",
            autoFinalizeAttempts: 0,
            autoFinalizeLastAttemptAt: null,
            autoFinalizeLastError: null,
        };
        const projectRow = (row: eformsign_doc) => async ({ select }: { select?: Record<string, boolean> }) =>
            select
                ? Object.fromEntries(Object.entries(row).filter(([field]) => select[field] === true))
                : row;

        it.each([
            { label: "assigned", branchId: fullRow.branchId, clientId: fullRow.clientId },
            { label: "unassigned", branchId: null, clientId: null },
        ])("maps an $label row from only the domain and ownership fields", async ({ branchId, clientId }) => {
            const row = { ...fullRow, branchId, clientId };
            eformsignDocModel.findUnique.mockImplementation(projectRow(row));

            const result = await repository.findByDocumentIdUnscoped(row.documentId);

            expect(eformsignDocModel.findUnique).toHaveBeenCalledTimes(1);
            const { where, select } = eformsignDocModel.findUnique.mock.calls[0][0];
            expect(where).toEqual({ documentId: row.documentId });
            // List mapper inputs independently of the repository's select constant.
            expect(select).toEqual({
                id: true,
                documentId: true,
                documentName: true,
                documentNumber: true,
                templateName: true,
                customerName: true,
                creatorName: true,
                lastEditorName: true,
                stepRecipientTypes: true,
                createdDate: true,
                updatedDate: true,
                statusType: true,
                statusDetail: true,
                stepType: true,
                stepIndex: true,
                stepName: true,
                stepRecipientType: true,
                stepRecipientName: true,
                stepRecipientSms: true,
                expiredDate: true,
                expired: true,
                clientId: true,
                documentKind: true,
                employeeScheduleId: true,
                templateId: true,
                voidedAt: true,
                voidedBy: true,
                branchId: true,
            });
            expect(result).toStrictEqual({ document: EformsignDocMapper.toDomain(row), branchId });
        });

        it("returns null when the document does not exist", async () => {
            eformsignDocModel.findUnique.mockResolvedValue(null);

            await expect(repository.findByDocumentIdUnscoped(fullRow.documentId)).resolves.toBeNull();

            expect(eformsignDocModel.findUnique).toHaveBeenCalledTimes(1);
        });

        it.each([
            {
                label: "named missing void column",
                error: Object.assign(new Error("column voided_at does not exist"), {
                    code: "P2022",
                    meta: { column: "eformsign_doc.voided_at" },
                }),
                templateId: fullRow.templateId,
            },
            { label: "missing column without metadata", error: pendingColumnWithoutFieldError, templateId: null },
        ])("preserves ownership on a compatibility retry for a $label", async ({ error, templateId }) => {
            eformsignDocModel.findUnique.mockRejectedValueOnce(error).mockImplementation(projectRow(fullRow));

            const result = await repository.findByDocumentIdUnscoped(fullRow.documentId);

            expect(eformsignDocModel.findUnique).toHaveBeenCalledTimes(2);
            const { where, select } = eformsignDocModel.findUnique.mock.calls[1][0];
            expect(where).toEqual({ documentId: fullRow.documentId });
            expect(select.branchId).toBe(true);
            expect(select).not.toHaveProperty("detailPayload");
            expect(result?.branchId).toBe(fullRow.branchId);
            expect(result?.document.templateId).toBe(templateId);
            expect(result?.document.voidedAt).toBeNull();
            expect(result?.document.voidedBy).toBeNull();
        });

        it("wraps a mapping failure without retrying the read", async () => {
            eformsignDocModel.findUnique.mockImplementation(projectRow({ ...fullRow, statusType: "" }));

            await expect(repository.findByDocumentIdUnscoped(fullRow.documentId))
                .rejects.toBeInstanceOf(EformsignDocMappingError);

            expect(eformsignDocModel.findUnique).toHaveBeenCalledTimes(1);
        });
    });

    describe("findCompletionHealMetadata", () => {
        it("reads only the classification columns and never builds the entity, even for a legacy-ordered row", async () => {
            const purgeRequestedAt = new Date("2026-10-02T00:00:00.000Z");
            eformsignDocModel.findUnique.mockResolvedValue({
                branchId: "branch-1",
                documentKind: "service_record_snapshot",
                templateId: "template-1",
                permanentPurgeRequestedAt: purgeRequestedAt,
                // A full-row mapper would reject this ordering; the narrow read ignores it.
                createdDate: new Date("2026-10-02T00:00:00.000Z"),
                updatedDate: new Date("2026-10-01T00:00:00.000Z"),
            });

            await expect(repository.findCompletionHealMetadata("doc-1")).resolves.toEqual(
                expect.objectContaining({
                    branchId: "branch-1",
                    documentKind: "service_record_snapshot",
                    templateId: "template-1",
                    permanentPurgeRequestedAt: purgeRequestedAt,
                }),
            );
            expect(eformsignDocModel.findUnique).toHaveBeenCalledWith({
                where: { documentId: "doc-1" },
                select: {
                    branchId: true,
                    documentKind: true,
                    templateId: true,
                    permanentPurgeRequestedAt: true,
                },
            });
        });

        it("returns null when no row exists", async () => {
            eformsignDocModel.findUnique.mockResolvedValue(null);

            await expect(repository.findCompletionHealMetadata("doc-1")).resolves.toBeNull();
        });

        it("reads the missing pending columns as null when the database has not had their migration", async () => {
            eformsignDocModel.findUnique
                .mockRejectedValueOnce(pendingColumnError)
                .mockResolvedValueOnce({ ...legacyRow, branchId: "branch-1" });

            await expect(repository.findCompletionHealMetadata("doc-1")).resolves.toEqual({
                branchId: "branch-1",
                documentKind: null,
                templateId: null,
                permanentPurgeRequestedAt: null,
            });
        });
    });

    it("loads page display fields with one branch-scoped query", async () => {
        eformsignDocModel.findMany.mockResolvedValue([
            {
                documentId: "doc-1",
                stepRecipientName: "  정다라  ",
            },
            {
                documentId: "doc-2",
                stepRecipientName: "   ",
            },
        ]);

        const result = await repository.findDisplayFieldsByDocumentIds(
            "branch-1",
            ["doc-1", "doc-2"],
        );

        expect(eformsignDocModel.findMany).toHaveBeenCalledTimes(1);
        expect(eformsignDocModel.findMany).toHaveBeenCalledWith({
            where: {
                branchId: "branch-1",
                documentId: { in: ["doc-1", "doc-2"] },
                permanentPurgeRequestedAt: null,
            },
            select: {
                documentId: true,
                stepRecipientName: true,
            },
        });
        expect(result).toEqual([
            { documentId: "doc-1", customerName: "정다라" },
            { documentId: "doc-2", customerName: null },
        ]);
    });

    it("retries status updates without pending classification columns", async () => {
        eformsignDocModel.updateMany
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce({ count: 1 });
        eformsignDocModel.findFirst
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce(legacyRow);

        const result = await repository.update("branch-1", createEntity());

        expect(eformsignDocModel.updateMany).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                data: expect.objectContaining({ documentKind: null }),
            }),
        );
        expect(eformsignDocModel.updateMany).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                data: expect.any(Object),
            }),
        );
        const retryData = eformsignDocModel.updateMany.mock.calls[1][0].data;
        expect(retryData).not.toHaveProperty("documentKind");
        expect(retryData).not.toHaveProperty("employeeScheduleId");
        expect(retryData).not.toHaveProperty("templateId");
        expect(retryData).not.toHaveProperty("documentName");
        expect(retryData).not.toHaveProperty("documentNumber");
        expect(result.statusType).toBe("050");
    });

    it("returns the newer branch-owned row when a status CAS refuses a stale webhook", async () => {
        const stale = EformsignDocEntity.reconstitute({
            ...createEntity().toJSON(),
            updatedDate: new Date("2026-07-01T00:00:00.000Z"),
        });
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        const currentUpdatedDate = new Date("2026-07-02T00:00:00.000Z");
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            updatedDate: currentUpdatedDate,
        });

        const result = await repository.updateIfSourceNewer("branch-1", stale);

        expect(eformsignDocModel.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 1,
                branchId: "branch-1",
                updatedDate: { lt: new Date("2026-07-01T00:00:00.000Z") },
                permanentPurgeRequestedAt: null,
                statusType: { notIn: ["047", "049", "099"] },
            },
        }));
        expect(result).toEqual({
            document: expect.objectContaining({ updatedDate: currentUpdatedDate }),
            applied: false,
        });
    });

    it("fences a stale ordinary update after a concurrent permanent purge", async () => {
        // LinkDocumentToClient can hold this pre-purge payload while the purge commits.
        // The UPDATE predicate, rather than a prior read, must prevent it restoring PII.
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });

        await expect(repository.update("branch-1", createEntity())).rejects.toThrow(
            "Eformsign doc not found for branch",
        );

        expect(eformsignDocModel.updateMany).toHaveBeenCalledWith({
            where: {
                id: 1,
                branchId: "branch-1",
                permanentPurgeRequestedAt: null,
                statusType: { notIn: ["047", "049", "099"] },
            },
            data: expect.objectContaining({
                clientId: 55,
                stepRecipientName: "정다라",
                stepRecipientSms: "01000006621",
            }),
        });
        expect(eformsignDocModel.findFirst).not.toHaveBeenCalled();
    });

    it("allows an ordinary update for a live, non-purge-pending document", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue(legacyRow);

        const result = await repository.update("branch-1", createEntity());

        expect(result.statusType).toBe("050");
        expect(eformsignDocModel.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 1,
                branchId: "branch-1",
                permanentPurgeRequestedAt: null,
                statusType: { notIn: ["047", "049", "099"] },
            },
        }));
    });

    it("atomically moves the document pointer from the old client to the new client", async () => {
        const branchId = "44444444-4444-4444-4444-444444444444";
        const transaction = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ clientId: 7 }])
                .mockResolvedValueOnce([{ id: 7 }, { id: 12 }])
                .mockResolvedValueOnce([{ id: 1, clientId: 7 }]),
            client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            eformsign_doc: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;
        const transactionalRepository = new SbEformsignDocRepository(prisma);

        await expect(
            transactionalRepository.linkClientIfActive(branchId, "doc-1", 12),
        ).resolves.toBe(true);

        const [peekSql] = transaction.$queryRaw.mock.calls[0];
        const [clientLockSql] = transaction.$queryRaw.mock.calls[1];
        const [documentLockSql] = transaction.$queryRaw.mock.calls[2];
        // Lock order: the owner is read without a lock, both client rows are locked next (id
        // order), and only then the document row. Service-record confirmation and receipt
        // promotion take the client row first, so this order cannot deadlock with them.
        expect(peekSql.strings.join(" ")).not.toContain("FOR UPDATE");
        expect(clientLockSql.strings.join(" ")).toContain("FROM client");
        expect(clientLockSql.strings.join(" ")).toContain("ORDER BY id");
        expect(clientLockSql.strings.join(" ")).toContain("FOR UPDATE");
        expect(documentLockSql.strings.join(" ")).toContain("FROM eformsign_doc");
        expect(documentLockSql.strings.join(" ")).toContain("permanent_purge_requested_at IS NULL");
        expect(documentLockSql.strings.join(" ")).toContain("status_type NOT IN ('047', '049', '099')");
        expect(documentLockSql.text).toMatch(/\$\d+::uuid/);
        expect(documentLockSql.strings.join(" ")).toContain("FOR UPDATE");
        expect(clientLockSql.text).toMatch(/\$\d+::uuid/);
        expect(transaction.client.updateMany).toHaveBeenCalledTimes(2);
        expect(transaction.client.updateMany).toHaveBeenNthCalledWith(1, {
            where: {
                id: 7,
                branchId,
                eDocId: "doc-1",
            },
            data: { eDocId: null },
        });
        expect(transaction.client.updateMany).toHaveBeenNthCalledWith(2, {
            where: { id: 12, branchId },
            data: { eDocId: "doc-1" },
        });
        expect(transaction.eformsign_doc.updateMany).toHaveBeenCalledWith({
            where: {
                id: 1,
                branchId,
                permanentPurgeRequestedAt: null,
                statusType: { notIn: ["047", "049", "099"] },
            },
            data: {
                clientId: 12,
                autoRegisteredClient: false,
            },
        });
    });

    it("rejects a legacy completion when the owning case has current revision evidence", async () => {
        const branchId = "44444444-4444-4444-4444-444444444444";
        const caseId = "55555555-5555-4555-8555-555555555555";
        const revisionId = "66666666-6666-4666-8666-666666666666";
        const transaction = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ clientId: 55 }])
                .mockResolvedValueOnce([{
                    id: 55,
                    eDocId: "doc-legacy",
                    branchId,
                }])
                .mockResolvedValueOnce([{
                    id: 1,
                    documentId: "doc-legacy",
                    clientId: 55,
                    branchId,
                    documentKind: "contract",
                    serviceRecordCaseId: caseId,
                    revisionId: null,
                    updatedDate: new Date("2026-08-01T00:00:00.000Z"),
                    createdDate: new Date("2026-07-01T00:00:00.000Z"),
                }])
                .mockResolvedValueOnce([{
                    id: caseId,
                    branchId,
                    clientId: 55,
                    currentRevisionId: revisionId,
                    currentUsableRevisionId: null,
                    currentUsableDocumentVersion: null,
                }]),
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;
        const fencedRepository = new SbEformsignDocRepository(prisma);

        await expect(fencedRepository.isCurrentContractDocument(branchId, "doc-legacy"))
            .resolves.toBe(false);
        // unlocked owner read, then client -> document -> case: the project-wide client-first order
        expect(transaction.$queryRaw).toHaveBeenCalledTimes(4);
        const sqlOf = (index: number) => transaction.$queryRaw.mock.calls[index]![0].strings.join(" ");
        expect(sqlOf(0)).not.toContain("FOR UPDATE");
        expect(sqlOf(1)).toMatch(/FROM client[\s\S]*FOR UPDATE/);
        expect(sqlOf(2)).toMatch(/FROM eformsign_doc[\s\S]*FOR UPDATE/);
        expect(sqlOf(3)).toMatch(/FROM service_record_case[\s\S]*FOR UPDATE/);
    });

    it("restarts the completion guard when the owner moved between the unlocked read and the document lock", async () => {
        const branchId = "44444444-4444-4444-4444-444444444444";
        const documentRow = (clientId: number) => ({
            id: 1,
            documentId: "doc-current",
            clientId,
            branchId,
            documentKind: "contract",
            serviceRecordCaseId: null,
            revisionId: null,
            updatedDate: new Date("2026-08-01T00:00:00.000Z"),
            createdDate: new Date("2026-07-01T00:00:00.000Z"),
        });
        const transaction = {
            $queryRaw: jest.fn()
                // attempt 1: unlocked read says client 55, the locked row says client 56 -> start over
                .mockResolvedValueOnce([{ clientId: 55 }])
                .mockResolvedValueOnce([{ id: 55, eDocId: null, branchId }])
                .mockResolvedValueOnce([documentRow(56)])
                // attempt 2: owner 56 is locked first, then the document, then the case
                .mockResolvedValueOnce([{ clientId: 56 }])
                .mockResolvedValueOnce([{ id: 56, eDocId: "doc-current", branchId }])
                .mockResolvedValueOnce([documentRow(56)])
                .mockResolvedValueOnce([]),
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;

        await expect(new SbEformsignDocRepository(prisma).isCurrentContractDocument(branchId, "doc-current"))
            .resolves.toBe(true);
        expect(prisma.$transaction).toHaveBeenCalledTimes(2);
        const clientLocks = transaction.$queryRaw.mock.calls
            .map(([query]) => query as { strings: string[]; values: unknown[] })
            .filter((query) => query.strings.join(" ").includes("FROM client"))
            .map((query) => query.values[0]);
        expect(clientLocks).toEqual([55, 56]);
    });

    it("answers false without locking anything when the document does not exist", async () => {
        const transaction = { $queryRaw: jest.fn().mockResolvedValueOnce([]) };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;

        await expect(new SbEformsignDocRepository(prisma).isCurrentContractDocument("branch", "missing"))
            .resolves.toBe(false);
        expect(transaction.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it("allows the current legacy contract when its case has no revision evidence", async () => {
        const branchId = "44444444-4444-4444-4444-444444444444";
        const transaction = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ clientId: 55 }])
                .mockResolvedValueOnce([{
                    id: 55,
                    eDocId: "doc-current",
                    branchId,
                }])
                .mockResolvedValueOnce([{
                    id: 1,
                    documentId: "doc-current",
                    clientId: 55,
                    branchId,
                    documentKind: "contract",
                    serviceRecordCaseId: null,
                    revisionId: null,
                    updatedDate: new Date("2026-08-01T00:00:00.000Z"),
                    createdDate: new Date("2026-07-01T00:00:00.000Z"),
                }])
                .mockResolvedValueOnce([]),
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;
        const fencedRepository = new SbEformsignDocRepository(prisma);

        await expect(fencedRepository.isCurrentContractDocument(branchId, "doc-current"))
            .resolves.toBe(true);
    });

    it("allows a revision-bound contract only for the case's current revision", async () => {
        const branchId = "44444444-4444-4444-4444-444444444444";
        const caseId = "55555555-5555-4555-8555-555555555555";
        const revisionId = "66666666-6666-4666-8666-666666666666";
        const transaction = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ clientId: 55 }])
                .mockResolvedValueOnce([{
                    id: 55,
                    eDocId: "doc-revision",
                    branchId,
                }])
                .mockResolvedValueOnce([{
                    id: 1,
                    documentId: "doc-revision",
                    clientId: 55,
                    branchId,
                    documentKind: "contract",
                    serviceRecordCaseId: caseId,
                    revisionId,
                    updatedDate: new Date("2026-08-01T00:00:00.000Z"),
                    createdDate: new Date("2026-07-01T00:00:00.000Z"),
                }])
                .mockResolvedValueOnce([{
                    id: caseId,
                    branchId,
                    clientId: 55,
                    currentRevisionId: revisionId,
                    currentUsableRevisionId: null,
                    currentUsableDocumentVersion: null,
                }]),
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;
        const fencedRepository = new SbEformsignDocRepository(prisma);

        await expect(fencedRepository.isCurrentContractDocument(branchId, "doc-revision"))
            .resolves.toBe(true);
    });

    it("does not replace a newer client pointer with a delayed completion", async () => {
        const branchId = "44444444-4444-4444-4444-444444444444";
        const transaction = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ clientId: 55, targetDocumentId: "doc-new", pointerClientIds: [] }])
                .mockResolvedValueOnce([{
                    id: 55,
                    eDocId: "doc-new",
                    branchId,
                }])
                .mockResolvedValueOnce([{
                    id: 1,
                    documentId: "doc-old",
                    clientId: 55,
                    branchId,
                    documentKind: "contract",
                    serviceRecordCaseId: null,
                    revisionId: null,
                    updatedDate: new Date("2026-08-01T00:00:00.000Z"),
                    createdDate: new Date("2026-07-01T00:00:00.000Z"),
                }])
                .mockResolvedValueOnce([{
                    id: 2,
                    documentId: "doc-new",
                    clientId: 55,
                    branchId,
                    serviceRecordCaseId: null,
                    revisionId: null,
                    updatedDate: new Date("2026-08-02T00:00:00.000Z"),
                    createdDate: new Date("2026-07-02T00:00:00.000Z"),
                }]),
            client: { updateMany: jest.fn() },
            eformsign_doc: { updateMany: jest.fn() },
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;
        const fencedRepository = new SbEformsignDocRepository(prisma);

        await expect(fencedRepository.linkClientIfActive(branchId, "doc-old", 55))
            .resolves.toBe(false);
        expect(transaction.client.updateMany).not.toHaveBeenCalled();
        expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
    });

    it("leaves the old pointer untouched when the target client disappeared before locking", async () => {
        const transaction = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ clientId: 7 }])
                .mockResolvedValueOnce([{ id: 7 }]),
            client: { updateMany: jest.fn() },
            eformsign_doc: { updateMany: jest.fn() },
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;
        const transactionalRepository = new SbEformsignDocRepository(prisma);

        await expect(
            transactionalRepository.linkClientIfActive("branch-1", "doc-1", 12),
        ).resolves.toBe(false);

        expect(transaction.client.updateMany).not.toHaveBeenCalled();
        expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
    });

    it("does not restore a client pointer when permanent purge owns the document lock", async () => {
        const transaction = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            client: { updateMany: jest.fn() },
            eformsign_doc: { updateMany: jest.fn() },
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;
        const transactionalRepository = new SbEformsignDocRepository(prisma);

        await expect(
            transactionalRepository.linkClientIfActive("branch-1", "doc-1", 7),
        ).resolves.toBe(false);

        expect(transaction.client.updateMany).not.toHaveBeenCalled();
        expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
    });

    describe("voided contract fence under the document row lock (BJJ-439)", () => {
        const branchId = "44444444-4444-4444-4444-444444444444";

        /**
         * A transaction double whose locked `eformsign_doc` selects behave like PostgreSQL for the
         * `voided_at` predicate: the candidate lock (the one that selects document_kind) hides a
         * voided row only when the SQL filters it, so a missing predicate is observable. The
         * pointed-document lock never filters voided rows in the double, because production must
         * keep matching a voided pointer.
         */
        function fakeTransaction(options: { candidateVoided: boolean; pointer: string | null }) {
            const candidate = {
                id: 2,
                documentId: "doc-new",
                clientId: 55,
                branchId,
                documentKind: "contract",
                serviceRecordCaseId: null,
                revisionId: null,
                updatedDate: new Date("2026-08-02T00:00:00.000Z"),
                createdDate: new Date("2026-07-02T00:00:00.000Z"),
            };
            const pointed = {
                id: 1,
                documentId: "doc-old-voided",
                clientId: 55,
                branchId,
                serviceRecordCaseId: null,
                revisionId: null,
                updatedDate: new Date("2026-07-01T00:00:00.000Z"),
                createdDate: new Date("2026-07-01T00:00:00.000Z"),
            };
            const queries: string[] = [];
            const $queryRaw = jest.fn().mockImplementation(async (query: { strings: string[] }) => {
                const sql = query.strings.join(" ");
                queries.push(sql);
                if (sql.includes("FROM eformsign_doc") && !sql.includes("FOR UPDATE")) return [{ clientId: 55, targetDocumentId: options.pointer, pointerClientIds: [] }];
                if (sql.includes("FROM client")) {
                    return [{ id: 55, eDocId: options.pointer, branchId }];
                }
                if (sql.includes("FROM eformsign_doc") && sql.includes("document_kind")) {
                    return options.candidateVoided && sql.includes("voided_at IS NULL") ? [] : [candidate];
                }
                if (sql.includes("FROM eformsign_doc")) return [pointed];
                if (sql.includes("FROM service_record_case")) return [];
                return [];
            });
            return {
                $queryRaw,
                queries,
                client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
                eformsign_doc: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            };
        }

        const repositoryFor = (transaction: ReturnType<typeof fakeTransaction>) =>
            new SbEformsignDocRepository({
                eformsign_doc: eformsignDocModel,
                $transaction: jest.fn((callback) => callback(transaction)),
            } as unknown as PrismaService);

        it("linkClientIfActive refuses a document that was voided after the caller's unlocked read", async () => {
            const transaction = fakeTransaction({ candidateVoided: true, pointer: null });

            await expect(repositoryFor(transaction).linkClientIfActive(branchId, "doc-new", 55))
                .resolves.toBe(false);

            const documentLock = transaction.queries.find((sql) =>
                sql.includes("FROM eformsign_doc") && sql.includes("document_kind"));
            expect(documentLock).toContain("voided_at IS NULL");
            expect(transaction.client.updateMany).not.toHaveBeenCalled();
            expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
        });

        it("linkClientIfActive still links a document that is not voided", async () => {
            const transaction = fakeTransaction({ candidateVoided: false, pointer: null });

            await expect(repositoryFor(transaction).linkClientIfActive(branchId, "doc-new", 55))
                .resolves.toBe(true);

            expect(transaction.client.updateMany).toHaveBeenCalledWith({
                where: { id: 55, branchId },
                data: { eDocId: "doc-new" },
            });
        });

        it("a newer contract still relinks when the client's pointer is a voided document", async () => {
            const transaction = fakeTransaction({ candidateVoided: false, pointer: "doc-old-voided" });

            await expect(repositoryFor(transaction).linkClientIfActive(branchId, "doc-new", 55))
                .resolves.toBe(true);

            // markVoided never clears the pointer, so the pointed-document lock must keep matching it.
            const pointedLock = transaction.queries.find((sql) =>
                sql.includes("FROM eformsign_doc") && sql.includes("FOR UPDATE") && !sql.includes("document_kind"));
            expect(pointedLock).toBeDefined();
            expect(pointedLock).not.toContain("voided_at");
            expect(transaction.client.updateMany).toHaveBeenCalledWith({
                where: { id: 55, branchId },
                data: { eDocId: "doc-new" },
            });
        });

        it("isCurrentContractDocument refuses a document that was voided after the caller's unlocked read", async () => {
            const transaction = fakeTransaction({ candidateVoided: true, pointer: "doc-new" });

            await expect(repositoryFor(transaction).isCurrentContractDocument(branchId, "doc-new"))
                .resolves.toBe(false);

            const documentLock = transaction.queries.find((sql) =>
                sql.includes("FROM eformsign_doc") && sql.includes("document_kind"));
            expect(documentLock).toContain("voided_at IS NULL");
        });

        it("isCurrentContractDocument still answers true for the pointed document that is not voided", async () => {
            const transaction = fakeTransaction({ candidateVoided: false, pointer: "doc-new" });

            await expect(repositoryFor(transaction).isCurrentContractDocument(branchId, "doc-new"))
                .resolves.toBe(true);
        });
    });

    it("starts over when the document owner moved between the unlocked read and the row lock", async () => {
        const branchId = "44444444-4444-4444-4444-444444444444";
        const transaction = {
            $queryRaw: jest.fn()
                // attempt 1: owner read as client 7, but the locked row says client 9
                .mockResolvedValueOnce([{ clientId: 7 }])
                .mockResolvedValueOnce([{ id: 7 }, { id: 12 }])
                .mockResolvedValueOnce([{ id: 1, clientId: 9 }])
                // attempt 2: consistent
                .mockResolvedValueOnce([{ clientId: 9 }])
                .mockResolvedValueOnce([{ id: 9 }, { id: 12 }])
                .mockResolvedValueOnce([{ id: 1, clientId: 9 }]),
            client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            eformsign_doc: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;
        const transactionalRepository = new SbEformsignDocRepository(prisma);

        await expect(transactionalRepository.linkClientIfActive(branchId, "doc-1", 12))
            .resolves.toBe(true);

        expect(prisma.$transaction).toHaveBeenCalledTimes(2);
        // Nothing was written by the abandoned attempt; the second one cleared the real owner (9).
        expect(transaction.client.updateMany).toHaveBeenNthCalledWith(1, {
            where: { id: 9, branchId, eDocId: "doc-1" },
            data: { eDocId: null },
        });
    });

    it("gives up loudly instead of linking when the owner keeps changing", async () => {
        const transaction = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ clientId: 7 }]).mockResolvedValueOnce([{ id: 7 }, { id: 12 }]).mockResolvedValueOnce([{ id: 1, clientId: 8 }])
                .mockResolvedValueOnce([{ clientId: 8 }]).mockResolvedValueOnce([{ id: 8 }, { id: 12 }]).mockResolvedValueOnce([{ id: 1, clientId: 9 }])
                .mockResolvedValueOnce([{ clientId: 9 }]).mockResolvedValueOnce([{ id: 9 }, { id: 12 }]).mockResolvedValueOnce([{ id: 1, clientId: 10 }]),
            client: { updateMany: jest.fn() },
            eformsign_doc: { updateMany: jest.fn() },
        };
        const prisma = {
            eformsign_doc: eformsignDocModel,
            $transaction: jest.fn((callback) => callback(transaction)),
        } as unknown as PrismaService;

        await expect(new SbEformsignDocRepository(prisma).linkClientIfActive("branch-1", "doc-1", 12))
            .rejects.toThrow("owner kept changing");
        expect(transaction.client.updateMany).not.toHaveBeenCalled();
        expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
    });

    it("adopts an unassigned row for the branch without creating a duplicate", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: "branch-1",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
            documentName: "기존 문서명",
            documentNumber: "DOC-001",
        });

        const result = await repository.upsertByDocumentId("branch-1", createEntity());

        expect(eformsignDocModel.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    documentId: "doc-1",
                    OR: [{ branchId: null }, { branchId: "branch-1" }],
                },
                data: expect.objectContaining({ branchId: "branch-1" }),
            }),
        );
        expect(eformsignDocModel.create).not.toHaveBeenCalled();
        expect(result.documentName).toBe("기존 문서명");
    });

    it.each(["updateIfSourceNewer", "updateWithOutcome"] as const)(
        "%s withholds ownership/identity only when requested", async (method) => {
            eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
            eformsignDocModel.findFirst.mockResolvedValue(legacyRow);
            const doc = createEntity();
            await repository[method]("branch-1", doc, { updateOwnershipIdentity: false });
            const withheld = eformsignDocModel.updateMany.mock.calls[0][0].data;
            for (const key of ["clientId", "documentKind", "employeeScheduleId", "templateId"]) {
                expect(withheld).not.toHaveProperty(key);
            }
            await repository[method]("branch-1", doc);
            const defaultData = eformsignDocModel.updateMany.mock.calls[1][0].data;
            expect(defaultData).toEqual({
                ...withheld, clientId: 55, documentKind: null, employeeScheduleId: null, templateId: null,
            });
        },
    );

    it.each([null, 55])("allows inferred adoption when the current owner is %s", async (clientId) => {
        const row = { ...legacyRow, branchId: "branch-1", clientId };
        eformsignDocModel.updateMany.mockImplementation(async ({ where, data }) => {
            expect(where).toEqual({
                documentId: "doc-1",
                OR: [{ branchId: null }, { branchId: "branch-1" }],
                AND: [{ OR: [{ clientId: null }, { clientId: 55 }] }],
            });
            Object.assign(row, data);
            return { count: 1 };
        });
        eformsignDocModel.findFirst.mockImplementation(async () => row);

        await repository.upsertByDocumentId("branch-1", createEntity(), { expectedOwnerClientId: 55 });
        expect(row.clientId).toBe(55);
        expect(eformsignDocModel.create).not.toHaveBeenCalled();
    });

    it("does not overwrite a client linked after inference, including the unique-create retry", async () => {
        const row = { ...legacyRow, branchId: "branch-1", clientId: 99 };
        eformsignDocModel.updateMany.mockImplementation(async ({ where, data }) => {
            const owners = where.AND?.[0]?.OR;
            const matches = !owners || owners.some((owner: { clientId: number | null }) => owner.clientId === row.clientId);
            if (matches) Object.assign(row, data);
            return { count: matches ? 1 : 0 };
        });
        eformsignDocModel.create.mockRejectedValue({ code: "P2002" });
        eformsignDocModel.findFirst.mockImplementation(async () => row);

        await expect(repository.upsertByDocumentId("branch-1", createEntity(), {
            preserveExistingMirrorProjection: true, expectedOwnerClientId: 55,
        })).rejects.toBeInstanceOf(EformsignDocOwnershipConflictError);
        expect(row.clientId).toBe(99);
        expect(eformsignDocModel.updateMany).toHaveBeenCalledTimes(2);
    });

    it("preserves stored document metadata when adopting without a name or number", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: "branch-1",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
            documentName: "기존 문서명",
            documentNumber: "DOC-001",
        });

        const result = await repository.upsertByDocumentId("branch-1", createEntity());

        const updateData = eformsignDocModel.updateMany.mock.calls[0][0].data;
        expect(updateData).not.toHaveProperty("documentId");
        expect(updateData).not.toHaveProperty("documentName");
        expect(updateData).not.toHaveProperty("documentNumber");
        expect(result.documentName).toBe("기존 문서명");
        expect(result.documentNumber).toBe("DOC-001");
    });

    it("creates a branch-owned row through the documentId upsert when no local row exists", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockResolvedValue({
            ...legacyRow,
            branchId: "branch-1",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
            documentName: null,
            documentNumber: null,
        });

        await repository.upsertByDocumentId("branch-1", createEntity());

        expect(eformsignDocModel.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    documentId: "doc-1",
                    branchId: "branch-1",
                }),
            }),
        );
    });

    it("updates an existing row owned by the same branch through the documentId upsert", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: "branch-1",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
            documentName: null,
            documentNumber: null,
        });

        await repository.upsertByDocumentId("branch-1", createEntity());

        expect(eformsignDocModel.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    documentId: "doc-1",
                    OR: [{ branchId: null }, { branchId: "branch-1" }],
                },
                data: expect.objectContaining({
                    branchId: "branch-1",
                    statusType: "050",
                }),
            }),
        );
        expect(eformsignDocModel.create).not.toHaveBeenCalled();
    });

    it("updates only ownership when adoption must preserve an existing ready projection", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: "branch-1",
            documentKind: "contract",
            employeeScheduleId: null,
            templateId: "template-1",
        });

        await repository.upsertByDocumentId("branch-1", createEntity(), {
            preserveExistingMirrorProjection: true,
        });

        expect(eformsignDocModel.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                data: {
                    branchId: "branch-1",
                    clientId: 55,
                    documentKind: null,
                },
            }),
        );
        const update = eformsignDocModel.updateMany.mock.calls[0][0].data;
        expect(update).not.toHaveProperty("statusType");
        expect(update).not.toHaveProperty("statusDetail");
        expect(update).not.toHaveProperty("updatedDate");
        expect(update).not.toHaveProperty("stepType");
        expect(update).not.toHaveProperty("templateId");
        expect(update).not.toHaveProperty("expired");
        expect(update).not.toHaveProperty("syncStatus");
    });

    it("still creates a complete pending projection for a newly adopted document", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockResolvedValue({
            ...legacyRow,
            branchId: "branch-1",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await repository.upsertByDocumentId("branch-1", createEntity(), {
            preserveExistingMirrorProjection: true,
        });

        expect(eformsignDocModel.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                documentId: "doc-1",
                branchId: "branch-1",
                statusType: "050",
            }),
        });
    });

    it("retries the conditional documentId update and read without pending columns", async () => {
        eformsignDocModel.updateMany
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce({ count: 1 });
        eformsignDocModel.findFirst
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce(legacyRow);

        await repository.upsertByDocumentId("branch-1", createEntity());

        const retry = eformsignDocModel.updateMany.mock.calls[1][0];
        expect(retry.where).toEqual({
            documentId: "doc-1",
            OR: [{ branchId: null }, { branchId: "branch-1" }],
        });
        expect(retry.data).not.toHaveProperty("documentId");
        expect(retry.data).not.toHaveProperty("documentKind");
        expect(retry.data).not.toHaveProperty("employeeScheduleId");
        expect(eformsignDocModel.findFirst).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                select: expect.objectContaining({ documentId: true }),
            }),
        );
    });

    it("does not transfer a document already owned by another branch", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );

        await expect(
            repository.upsertByDocumentId("branch-1", createEntity()),
        ).rejects.toThrow("belongs to another branch");

        expect(eformsignDocModel.upsert).not.toHaveBeenCalled();
        expect(eformsignDocModel.updateMany).toHaveBeenCalledTimes(2);
    });

    it("allows only one branch to atomically adopt the same unassigned document", async () => {
        let owner: string | null = null;
        eformsignDocModel.updateMany.mockImplementation(
            ({ where, data }: {
                where: {
                    documentId: string;
                    OR?: Array<{ branchId: string | null }>;
                };
                data: { branchId?: string };
            }) => {
                const allowedOwners = where.OR?.map((candidate) => candidate.branchId) ?? [];
                if (where.documentId !== "doc-1" || !allowedOwners.includes(owner)) {
                    return Promise.resolve({ count: 0 });
                }
                owner = data.branchId ?? owner;
                return Promise.resolve({ count: 1 });
            },
        );
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );
        eformsignDocModel.findFirst.mockImplementation(
            ({ where }: {
                where: { OR?: Array<{ branchId: string | null }> };
            }) => Promise.resolve(
                where.OR?.some((candidate) => candidate.branchId === owner)
                    ? {
                        ...legacyRow,
                        branchId: owner,
                        documentKind: null,
                        employeeScheduleId: null,
                        templateId: null,
                        documentName: null,
                        documentNumber: null,
                    }
                    : null,
            ),
        );

        const results = await Promise.allSettled([
            repository.upsertByDocumentId("branch-1", createEntity()),
            repository.upsertByDocumentId("branch-2", createEntity()),
        ]);

        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
        expect(owner).toBe("branch-1");
        expect(results[1]).toEqual(expect.objectContaining({
            status: "rejected",
            reason: expect.any(EformsignDocOwnershipConflictError),
        }));
    });

    it("atomically upserts an unassigned document by documentId and only updates status fields", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: "template-1",
            documentName: "외부 문서",
            documentNumber: "DOC-001",
            templateName: "표준 계약서",
            customerName: "김고객",
            creatorName: "생성자",
            lastEditorName: "편집자",
            stepRecipientTypes: "05,06",
        });
        const doc = EformsignDocEntity.reconstitute({
            ...legacyRow,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: "template-1",
            documentName: "외부 문서",
            documentNumber: "DOC-001",
            templateName: "표준 계약서",
            customerName: "김고객",
            creatorName: "생성자",
            lastEditorName: "편집자",
            stepRecipientTypes: ["05", "06"],
        });

        await repository.upsertUnassignedByDocumentId(doc);

        const args = eformsignDocModel.updateMany.mock.calls[0][0];
        expect(args.where).toEqual({
            AND: [
                { documentId: "doc-1", branchId: null },
                {
                    updatedDate: { lte: legacyRow.updatedDate },
                    permanentPurgeRequestedAt: null,
                    statusType: { notIn: ["047", "049", "099"] },
                },
            ],
        });
        expect(args.data).toEqual({
            statusType: "050",
            statusDetail: "완료",
            expiredDate: new Date("2026-08-01T00:00:00.000Z"),
            createdDate: new Date("2026-07-01T00:00:00.000Z"),
            stepType: "05",
            stepIndex: "1",
            stepName: "이용자",
            expired: false,
            updatedDate: legacyRow.updatedDate,
            documentName: "외부 문서",
            documentNumber: "DOC-001",
            templateId: "template-1",
            templateName: "표준 계약서",
        });
        expect(args.data).not.toHaveProperty("branchId");
        expect(args.data).not.toHaveProperty("clientId");
        expect(args.data).not.toHaveProperty("documentKind");
        expect(args.data).not.toHaveProperty("stepRecipientName");
        expect(args.data).not.toHaveProperty("customerName");
        expect(args.data).not.toHaveProperty("creatorName");
        expect(args.data).not.toHaveProperty("lastEditorName");
        expect(args.data).not.toHaveProperty("stepRecipientTypes");
    });

    it("updates an assigned row without writing any local-only ownership fields", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: "branch-1",
            documentKind: "service_record_snapshot",
            employeeScheduleId: 77,
            templateId: "template-1",
            serviceRecordCaseId: "case-1",
            snapshotVersion: 3,
            snapshotChunkIndex: 2,
        });

        await repository.upsertUnassignedByDocumentId(createEntity(), {
            allowAssignedUpdate: true,
            updateListDisplayFields: true,
        });

        const args = eformsignDocModel.updateMany.mock.calls[0][0];
        expect(args.where).toEqual({
            AND: [
                { documentId: "doc-1" },
                {
                    updatedDate: { lte: legacyRow.updatedDate },
                    permanentPurgeRequestedAt: null,
                    statusType: { notIn: ["047", "049", "099"] },
                },
            ],
        });
        expect(args.data).not.toHaveProperty("branchId");
        expect(args.data).not.toHaveProperty("clientId");
        expect(args.data).not.toHaveProperty("documentKind");
        expect(args.data).not.toHaveProperty("employeeScheduleId");
        expect(args.data).not.toHaveProperty("serviceRecordCaseId");
        expect(args.data).not.toHaveProperty("snapshotVersion");
        expect(args.data).not.toHaveProperty("snapshotChunkIndex");
    });

    it("atomically withdraws a completed projection before mirror files are synchronized", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: "branch-1",
        });

        await repository.upsertUnassignedByDocumentId(createEntity(), {
            allowAssignedUpdate: true,
            markMirrorPending: true,
        });

        const update = eformsignDocModel.updateMany.mock.calls[0][0];
        expect(update.data)
            .toEqual(expect.objectContaining({ statusType: "050", syncStatus: "pending" }));
        const staleGuard = update.where.AND[1];
        expect(staleGuard.OR).toContainEqual({
            detailSourceUpdatedDate: { lt: legacyRow.updatedDate },
        });
        expect(staleGuard.OR).toContainEqual({
            AND: expect.arrayContaining([
                { detailSourceUpdatedDate: legacyRow.updatedDate },
                {
                    OR: expect.arrayContaining([
                        { syncStatus: { in: ["pending", "partial", "failed"] } },
                        {
                            detailPayload: {
                                path: ["current_status", "status_type"],
                                equals: "062",
                            },
                        },
                        {
                            detailPayload: {
                                path: ["current_status", "status_type"],
                                equals: "doc_reject_reviewer",
                            },
                        },
                    ]),
                },
            ]),
        });
        expect(JSON.stringify(staleGuard)).not.toContain(
            JSON.stringify({
                statusType: {
                    notIn: [...EFORMSIGN_COMPLETED_STATUS_STORAGE_VALUES],
                },
            }),
        );
    });

    it.each(["072", "050"])(
        "allows a same-generation review-stage row to advance to terminal status %s",
        async (statusType) => {
            eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
            eformsignDocModel.findFirst.mockResolvedValue({
                ...legacyRow,
                statusType,
                branchId: "branch-1",
            });
            const incoming = EformsignDocEntity.reconstitute({
                ...legacyRow,
                statusType,
                documentKind: null,
                employeeScheduleId: null,
                templateId: null,
            });

            await repository.upsertUnassignedByDocumentId(incoming, {
                allowAssignedUpdate: true,
                markMirrorPending: true,
            });

            const staleGuard = eformsignDocModel.updateMany.mock.calls[0][0].where.AND[1];
            expect(staleGuard.OR).toContainEqual({
                AND: expect.arrayContaining([
                    { detailSourceUpdatedDate: legacyRow.updatedDate },
                    {
                        OR: expect.arrayContaining([
                            {
                                detailPayload: {
                                    path: ["current_status", "status_type"],
                                    equals: "062",
                                },
                            },
                            {
                                detailPayload: {
                                    path: ["current_status", "status_type"],
                                    equals: "071",
                                },
                            },
                        ]),
                    },
                ]),
            });
        },
    );

    it("refuses a same-generation retry of an already terminal status", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );
        eformsignDocModel.count.mockResolvedValue(1);

        await expect(repository.upsertUnassignedByDocumentId(createEntity(), {
            allowAssignedUpdate: true,
            markMirrorPending: true,
        })).rejects.toBeInstanceOf(EformsignDocStaleUpdateError);

        const staleGuard = eformsignDocModel.updateMany.mock.calls[0][0].where.AND[1];
        expect(staleGuard.OR).toEqual([
            { detailSourceUpdatedDate: null },
            { detailSourceUpdatedDate: { lt: legacyRow.updatedDate } },
            {
                AND: expect.arrayContaining([
                    { detailSourceUpdatedDate: legacyRow.updatedDate },
                    {
                        OR: expect.arrayContaining([
                            { syncStatus: { in: ["pending", "partial", "failed"] } },
                        ]),
                    },
                ]),
            },
        ]);
    });

    it("refuses a same-generation terminal row moving back to review stage", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );
        eformsignDocModel.count.mockResolvedValue(1);
        const incoming = EformsignDocEntity.reconstitute({
            ...legacyRow,
            statusType: "062",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await expect(repository.upsertUnassignedByDocumentId(incoming, {
            allowAssignedUpdate: true,
            markMirrorPending: true,
        })).rejects.toBeInstanceOf(EformsignDocStaleUpdateError);

        const staleGuard = eformsignDocModel.updateMany.mock.calls[0][0].where.AND[1];
        expect(staleGuard.AND[1].OR).toEqual(expect.arrayContaining([
            { detailSourceUpdatedDate: null },
            { detailSourceUpdatedDate: { lt: legacyRow.updatedDate } },
            {
                AND: expect.arrayContaining([
                    { detailSourceUpdatedDate: legacyRow.updatedDate },
                    {
                        OR: expect.arrayContaining([
                            { syncStatus: { in: ["pending", "partial", "failed"] } },
                        ]),
                    },
                ]),
            },
        ]));
    });

    it("allows a newer terminal generation regardless of the stored completion status", async () => {
        const newerUpdatedDate = new Date("2026-07-02T00:00:00.000Z");
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            updatedDate: newerUpdatedDate,
            statusType: "072",
            branchId: "branch-1",
        });
        const incoming = EformsignDocEntity.reconstitute({
            ...legacyRow,
            updatedDate: newerUpdatedDate,
            statusType: "072",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await repository.upsertUnassignedByDocumentId(incoming, {
            allowAssignedUpdate: true,
            markMirrorPending: true,
        });

        const staleGuard = eformsignDocModel.updateMany.mock.calls[0][0].where.AND[1];
        expect(staleGuard.OR).toContainEqual({
            detailSourceUpdatedDate: { lt: newerUpdatedDate },
        });
    });

    it("creates a newly discovered document with every local-only field unassigned", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockResolvedValue({
            ...legacyRow,
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: "template-1",
            serviceRecordCaseId: null,
            snapshotVersion: null,
            snapshotChunkIndex: null,
        });
        const unassigned = EformsignDocEntity.reconstitute({
            ...legacyRow,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: "template-1",
        });

        await repository.upsertUnassignedByDocumentId(unassigned, {
            allowAssignedUpdate: true,
        });

        const createData = eformsignDocModel.create.mock.calls[0][0].data;
        expect(createData).toEqual(expect.objectContaining({
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
        }));
        // These nullable relation/snapshot columns are deliberately omitted so Prisma
        // applies their null defaults; the backfill has no source value for them.
        expect(createData).not.toHaveProperty("serviceRecordCaseId");
        expect(createData).not.toHaveProperty("snapshotVersion");
        expect(createData).not.toHaveProperty("snapshotChunkIndex");
    });

    it("guards a terminal row from a non-terminal downgrade in the updateMany predicate", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );
        eformsignDocModel.count.mockResolvedValue(1);
        const incoming = EformsignDocEntity.reconstitute({
            ...legacyRow,
            updatedDate: new Date("2026-07-02T00:00:00.000Z"),
            statusType: "060",
            statusDetail: "서명 요청",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await expect(
            repository.upsertUnassignedByDocumentId(incoming, {
                allowAssignedUpdate: true,
            }),
        ).rejects.toBeInstanceOf(EformsignDocStaleUpdateError);

        const staleGuard = eformsignDocModel.updateMany.mock.calls[0][0].where.AND[1];
        expect(staleGuard.AND).toEqual(
            expect.arrayContaining([
                {
                    statusType: {
                        notIn: expect.arrayContaining(["050", "080", "099"]),
                    },
                },
            ]),
        );
    });

    it("allows an unassigned 062 document to advance to 070 in the updateMany predicate", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            statusType: "070",
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });
        const incoming = EformsignDocEntity.reconstitute({
            ...legacyRow,
            statusType: "070",
            statusDetail: "검토 요청",
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await repository.upsertUnassignedByDocumentId(incoming);

        const staleGuard = eformsignDocModel.updateMany.mock.calls[0][0].where.AND[1];
        expect(staleGuard).toEqual({
            updatedDate: { lte: legacyRow.updatedDate },
            permanentPurgeRequestedAt: null,
            statusType: { notIn: [...UNASSIGNED_TERMINAL_STATUS_CODES] },
        });
        expect(staleGuard.statusType.notIn).not.toContain("062");
        expect(staleGuard.statusType.notIn).toEqual(
            expect.arrayContaining(["050", "080", "099"]),
        );
    });

    it.each([
        ["062", "060"],
        ["062", "063"],
        ["071", "060"],
        ["071", "063"],
        ["62", "060"],
        ["71", "060"],
        ["doc_accept_participant", "060"],
        ["doc_reject_reviewer", "060"],
    ])(
        "blocks review-stage status %s from transitioning backward to %s in the updateMany predicate",
        async (storedStatus, incomingStatus) => {
            eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
            eformsignDocModel.create.mockRejectedValue(
                Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
            );
            eformsignDocModel.count.mockResolvedValue(1);
            const incoming = EformsignDocEntity.reconstitute({
                ...legacyRow,
                statusType: incomingStatus,
                statusDetail: "서명 요청",
                updatedDate: new Date("2026-07-02T00:00:00.000Z"),
                documentKind: null,
                employeeScheduleId: null,
                templateId: null,
            });

            await expect(
                repository.upsertUnassignedByDocumentId(incoming, {
                    allowAssignedUpdate: true,
                }),
            ).rejects.toBeInstanceOf(EformsignDocStaleUpdateError);

            const staleGuard = eformsignDocModel.updateMany.mock.calls[0][0].where.AND[1];
            expect(staleGuard.AND).toEqual(expect.arrayContaining([
                {
                    OR: [
                        {
                            statusType: {
                                notIn: [...UNASSIGNED_REVIEW_STAGE_STATUS_STORAGE_VALUES],
                            },
                        },
                        { statusType: incomingStatus },
                    ],
                },
            ]));
            expect(staleGuard.AND[1].OR[0].statusType.notIn).toContain(storedStatus);
        },
    );

    // 071 belongs here because the review stage is a cycle: a reviewer can reject what a
    // participant accepted, and the 070 in between is exactly what a backfill reconciles.
    it.each(["070", "071", "080"])(
        "allows review-stage rows to advance to %s in the updateMany predicate",
        async (statusType) => {
            eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
            eformsignDocModel.findFirst.mockResolvedValue({
                ...legacyRow,
                statusType,
                branchId: null,
                clientId: null,
                documentKind: null,
                employeeScheduleId: null,
                templateId: null,
            });
            const incoming = EformsignDocEntity.reconstitute({
                ...legacyRow,
                statusType,
                documentKind: null,
                employeeScheduleId: null,
                templateId: null,
            });

            await repository.upsertUnassignedByDocumentId(incoming);

            const staleGuard = eformsignDocModel.updateMany.mock.calls[0][0].where.AND[1];
            expect(
                UNASSIGNED_FORWARD_STATUS_CODES_AFTER_REVIEW_STAGE.has(statusType),
            ).toBe(true);
            expect(JSON.stringify(staleGuard)).not.toContain(
                JSON.stringify([...UNASSIGNED_REVIEW_STAGE_STATUS_CODES]),
            );
        },
    );

    it("omits expired from list-sourced updates so an existing expired row is preserved", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            expired: true,
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await repository.upsertUnassignedByDocumentId(createEntity(), {
            updateExpired: false,
        });

        expect(eformsignDocModel.updateMany.mock.calls[0][0].data)
            .not.toHaveProperty("expired");
    });

    it("repairs createdDate on update so the list sorts by when eformsign made the document", async () => {
        // The create and adopt paths store the moment we wrote the row, so a contract
        // adopted long after it was created sorts as if it were new. Creation time is the
        // list's sort key, so reconciling from a response that carries it puts that right.
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await repository.upsertUnassignedByDocumentId(createEntity());

        expect(eformsignDocModel.updateMany.mock.calls[0][0].data.createdDate)
            .toEqual(legacyRow.createdDate);
    });

    it("leaves createdDate alone when the caller had to invent one", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await repository.upsertUnassignedByDocumentId(createEntity(), {
            updateCreatedDate: false,
        });

        expect(eformsignDocModel.updateMany.mock.calls[0][0].data)
            .not.toHaveProperty("createdDate");
    });

    it("repairs createdDate even when the event is refused as stale", async () => {
        // An adopted row stores the moment of adoption as both createdDate and
        // updatedDate, so an unchanged older vendor document is always "stale" and the
        // guarded update never runs — which is exactly the row whose sort key is wrong.
        // update refused → create races → P2002 → same guarded update refused again.
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );
        eformsignDocModel.count.mockResolvedValue(1);

        await expect(repository.upsertUnassignedByDocumentId(createEntity()))
            .rejects.toBeInstanceOf(EformsignDocStaleUpdateError);

        const repair = eformsignDocModel.updateMany.mock.calls.at(-1)![0];
        expect(repair.data).toEqual({ createdDate: legacyRow.createdDate });
        // Ownership and destructive-state fences still apply, and rows that
        // already agree are left alone.
        expect(repair.where).toEqual({
            AND: [
                { documentId: "doc-1", branchId: null },
                { permanentPurgeRequestedAt: null },
                { statusType: { notIn: ["047", "049", "099"] } },
                { createdDate: { not: legacyRow.createdDate } },
            ],
        });
    });

    it("omits expiredDate from list-sourced updates so a real expiry survives", async () => {
        // The list carries no expired_date, so what the mirror computed is only its
        // fallback guess — writing it would overwrite a date the vendor actually gave us.
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await repository.upsertUnassignedByDocumentId(createEntity(), {
            updateExpiredDate: false,
        });

        expect(eformsignDocModel.updateMany.mock.calls[0][0].data)
            .not.toHaveProperty("expiredDate");
    });

    it("omits statusDetail from list-sourced updates so a webhook-written detail survives", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            statusDetail: "만료",
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
        });

        await repository.upsertUnassignedByDocumentId(createEntity(), {
            updateStatusDetail: false,
        });

        const { data } = eformsignDocModel.updateMany.mock.calls[0][0];
        expect(data).not.toHaveProperty("statusDetail");
        // The rest of the status still has to land, or the row would freeze.
        expect(data).toHaveProperty("statusType");
    });

    it("upserts the same document twice without creating a duplicate row", async () => {
        let storedRow: Record<string, unknown> | null = null;
        eformsignDocModel.updateMany.mockImplementation(
            ({ data }: { data: Record<string, unknown> }) => {
                if (!storedRow) {
                    return Promise.resolve({ count: 0 });
                }
                storedRow = { ...storedRow, ...data };
                return Promise.resolve({ count: 1 });
            },
        );
        eformsignDocModel.create.mockImplementation(
            ({ data }: { data: Record<string, unknown> }) => {
                storedRow = { id: 1, ...data };
                return Promise.resolve(storedRow);
            },
        );
        eformsignDocModel.findFirst.mockImplementation(() => Promise.resolve(storedRow));

        await repository.upsertUnassignedByDocumentId(createEntity(), {
            allowAssignedUpdate: true,
        });
        await repository.upsertUnassignedByDocumentId(createEntity(), {
            allowAssignedUpdate: true,
        });

        expect(eformsignDocModel.create).toHaveBeenCalledTimes(1);
        expect(eformsignDocModel.updateMany).toHaveBeenCalledTimes(2);
        expect(storedRow).toEqual(expect.objectContaining({ documentId: "doc-1" }));
    });

    it("does not update a branch-owned row when an unassigned mirror loses the ownership race", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );

        await expect(
            repository.upsertUnassignedByDocumentId(createEntity()),
        ).rejects.toBeInstanceOf(EformsignDocOwnershipConflictError);

        expect(eformsignDocModel.updateMany).toHaveBeenCalledTimes(2);
        expect(eformsignDocModel.updateMany).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                where: expect.objectContaining({
                    AND: expect.arrayContaining([{ documentId: "doc-1", branchId: null }]),
                }),
            }),
        );
        expect(eformsignDocModel.updateMany).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                where: expect.objectContaining({
                    AND: expect.arrayContaining([{ documentId: "doc-1", branchId: null }]),
                }),
            }),
        );
    });

    it("retries an unassigned mirror update after a concurrent create wins with P2002", async () => {
        eformsignDocModel.updateMany
            .mockResolvedValueOnce({ count: 0 })
            .mockResolvedValueOnce({ count: 1 });
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
            documentName: null,
            documentNumber: null,
        });

        await expect(
            repository.upsertUnassignedByDocumentId(createEntity()),
        ).resolves.toEqual(expect.objectContaining({ documentId: "doc-1" }));

        expect(eformsignDocModel.create).toHaveBeenCalledTimes(1);
        expect(eformsignDocModel.updateMany).toHaveBeenCalledTimes(2);
    });

    it("keeps the pending-column compatibility fallback for unassigned mirror updates", async () => {
        eformsignDocModel.updateMany
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce({ count: 1 });
        eformsignDocModel.findFirst
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce(legacyRow);

        await repository.upsertUnassignedByDocumentId(createEntity());

        const retry = eformsignDocModel.updateMany.mock.calls[1][0];
        expect(retry.where).toEqual({
            AND: [
                { documentId: "doc-1", branchId: null },
                {
                    updatedDate: { lte: legacyRow.updatedDate },
                    permanentPurgeRequestedAt: null,
                    statusType: { notIn: ["047", "049", "099"] },
                },
            ],
        });
        expect(retry.data).not.toHaveProperty("documentKind");
        expect(retry.data).not.toHaveProperty("employeeScheduleId");
        expect(retry.data).not.toHaveProperty("templateId");
        expect(eformsignDocModel.findFirst).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                select: expect.objectContaining({ documentId: true }),
            }),
        );
    });

    it("removes mirror-only predicates when a pending-column retry uses the legacy schema", async () => {
        eformsignDocModel.updateMany
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce({ count: 1 });
        eformsignDocModel.findFirst
            .mockRejectedValueOnce(pendingColumnError)
            .mockResolvedValueOnce(legacyRow);

        await repository.upsertUnassignedByDocumentId(createEntity(), {
            markMirrorPending: true,
        });

        const retry = eformsignDocModel.updateMany.mock.calls[1][0];
        expect(retry.where.AND[0]).toEqual({
            documentId: "doc-1",
            branchId: null,
        });
        expect(retry.where.AND[1]).toEqual(expect.objectContaining({
            updatedDate: { lte: legacyRow.updatedDate },
            permanentPurgeRequestedAt: null,
            statusType: { notIn: ["047", "049", "099"] },
        }));
        expect(JSON.stringify(retry.where)).not.toMatch(
            /detailSourceUpdatedDate|detailPayload|syncStatus/,
        );
        expect(retry.data).not.toHaveProperty("syncStatus");
    });

    it("refuses a stale mirror update without reporting an ownership conflict", async () => {
        // Zero updated rows while a row still matches the ownership predicate means the
        // stored state is already at least as new. Reporting a conflict here would send the
        // caller down the branch-owned path and apply the stale event we just refused.
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
        );
        eformsignDocModel.count.mockResolvedValue(1);

        await expect(
            repository.upsertUnassignedByDocumentId(createEntity()),
        ).rejects.toBeInstanceOf(EformsignDocStaleUpdateError);

        expect(eformsignDocModel.count).toHaveBeenCalledWith({
            where: { documentId: "doc-1", branchId: null },
        });
    });

    it("guards the update with the incoming timestamp so a late webhook cannot win a race", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue(legacyRow);

        await repository.upsertUnassignedByDocumentId(createEntity());

        const args = eformsignDocModel.updateMany.mock.calls[0][0];
        expect(args.where.AND).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    updatedDate: { lte: legacyRow.updatedDate },
                    permanentPurgeRequestedAt: null,
                    statusType: { notIn: ["047", "049", "099"] },
                }),
            ]),
        );
    });

    it("updates all list display fields only for the mirror path", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: "template-1",
            documentName: "외부 문서",
            documentNumber: "DOC-001",
            templateName: "표준 계약서",
            customerName: "김고객",
            creatorName: "생성자",
            lastEditorName: "편집자",
            stepRecipientTypes: "05,06",
        });
        const doc = EformsignDocEntity.reconstitute({
            ...legacyRow,
            clientId: null,
            documentNumber: "DOC-001",
            templateName: "표준 계약서",
            customerName: "김고객",
            creatorName: "생성자",
            lastEditorName: "편집자",
            stepRecipientTypes: ["05", "06"],
        });

        await repository.upsertUnassignedByDocumentId(doc, {
            updateListDisplayFields: true,
        });

        expect(eformsignDocModel.updateMany.mock.calls[0][0].data).toEqual(
            expect.objectContaining({
                documentNumber: "DOC-001",
                templateName: "표준 계약서",
                customerName: "김고객",
                creatorName: "생성자",
                lastEditorName: "편집자",
                stepRecipientTypes: "05,06",
            }),
        );
    });

    it("omits blank optional metadata when updating an unassigned document", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({
            ...legacyRow,
            branchId: null,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: null,
            documentName: "기존 문서명",
            documentNumber: null,
        });
        const doc = EformsignDocEntity.reconstitute({
            ...legacyRow,
            clientId: null,
            documentKind: null,
            employeeScheduleId: null,
            templateId: "   ",
            documentName: "   ",
            documentNumber: null,
            templateName: "   ",
        });

        await repository.upsertUnassignedByDocumentId(doc);

        const update = eformsignDocModel.updateMany.mock.calls[0][0].data;
        expect(update).not.toHaveProperty("documentName");
        expect(update).not.toHaveProperty("documentNumber");
        expect(update).not.toHaveProperty("templateId");
        expect(update).not.toHaveProperty("templateName");
    });

    it.each(["", "   "])(
        "omits documentName when claiming completion with blank input %p",
        async (documentName) => {
            eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });

            await repository.claimCompletionStatus("branch-1", {
                documentId: "doc-1",
                statusType: "050",
                statusDetail: "완료",
                stepType: "05",
                stepIndex: "1",
                stepName: "이용자",
                expired: false,
                documentName,
                templateName: documentName,
            });

            expect(eformsignDocModel.updateMany.mock.calls[0][0].data.documentName).toBeUndefined();
            expect(eformsignDocModel.updateMany.mock.calls[0][0].data.templateName).toBeUndefined();
        },
    );

    it("does not advance completion to wall-clock time when the webhook has no timestamp", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });

        await repository.claimCompletionStatus("branch-1", {
            documentId: "doc-1",
            statusType: "050",
            statusDetail: "완료",
            stepType: "05",
            stepIndex: "1",
            stepName: "이용자",
            expired: false,
        });

        expect(eformsignDocModel.updateMany.mock.calls[0][0].data)
            .not.toHaveProperty("updatedDate");
    });

    it("leaves the stored step columns out of the completion update when the claim carries none", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });

        await repository.claimCompletionStatus("branch-1", {
            documentId: "doc-1",
            statusType: "050",
            statusDetail: "완료",
            stepName: "이용자",
            expired: false,
        });

        const data = eformsignDocModel.updateMany.mock.calls[0][0].data;
        expect(data).not.toHaveProperty("stepType");
        expect(data).not.toHaveProperty("stepIndex");
        expect(data).toMatchObject({ statusType: "050", statusDetail: "완료", stepName: "이용자" });
    });

    it("writes the claim's step columns when it carries them", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 1 });

        await repository.claimCompletionStatus("branch-1", {
            documentId: "doc-1",
            statusType: "050",
            statusDetail: "완료",
            stepType: "06",
            stepIndex: "5",
            stepName: "이용자",
            expired: false,
        });

        expect(eformsignDocModel.updateMany.mock.calls[0][0].data)
            .toMatchObject({ stepType: "06", stepIndex: "5" });
    });

    it("refuses a stale completion claim with an atomic vendor timestamp guard", async () => {
        const sourceUpdatedDate = new Date("2026-07-01T00:00:00.000Z");
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.findFirst.mockResolvedValue({
            id: 1,
            updatedDate: new Date("2026-07-02T00:00:00.000Z"),
        });

        const result = await repository.claimCompletionStatus("branch-1", {
            documentId: "doc-1",
            statusType: "050",
            statusDetail: "완료",
            stepType: "05",
            stepIndex: "1",
            stepName: "이용자",
            expired: false,
            sourceUpdatedDate,
            documentName: "오래된 제목",
        });

        expect(result).toBe("stale");
        expect(eformsignDocModel.updateMany).toHaveBeenCalledTimes(1);
        expect(eformsignDocModel.updateMany).toHaveBeenCalledWith({
            where: {
                branchId: "branch-1",
                documentId: "doc-1",
                permanentPurgeRequestedAt: null,
                statusType: { notIn: ["050", "047", "049", "099"] },
                updatedDate: { lt: sourceUpdatedDate },
            },
            data: expect.objectContaining({ updatedDate: sourceUpdatedDate }),
        });
    });

    it("classifies an older same-status completion as stale without overwriting metadata", async () => {
        const sourceUpdatedDate = new Date("2026-07-01T00:00:00.000Z");
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.findFirst.mockResolvedValue({
            id: 1,
            statusType: "050",
            updatedDate: new Date("2026-07-02T00:00:00.000Z"),
        });

        const result = await repository.claimCompletionStatus("branch-1", {
            documentId: "doc-1",
            statusType: "050",
            statusDetail: "완료",
            stepType: "05",
            stepIndex: "1",
            stepName: "이용자",
            expired: false,
            sourceUpdatedDate,
            documentName: "오래된 제목",
        });

        expect(result).toBe("stale");
        expect(eformsignDocModel.updateMany).toHaveBeenCalledTimes(1);
    });

    it("does not resurrect a deleted tombstone from a timestamp-less PDF completion", async () => {
        eformsignDocModel.updateMany.mockResolvedValue({ count: 0 });
        eformsignDocModel.findFirst.mockResolvedValue({
            id: 1,
            statusType: "049",
            updatedDate: new Date("2026-07-02T00:00:00.000Z"),
            permanentPurgeRequestedAt: null,
        });

        const result = await repository.claimCompletionStatus("branch-1", {
            documentId: "doc-1",
            statusType: "050",
            statusDetail: "완료",
            stepType: "05",
            stepIndex: "1",
            stepName: "이용자",
            expired: false,
        });

        expect(result).toBe("stale");
        expect(eformsignDocModel.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                permanentPurgeRequestedAt: null,
                statusType: { notIn: ["050", "047", "049", "099"] },
            }),
        }));
        expect(eformsignDocModel.updateMany).toHaveBeenCalledTimes(1);
    });

    it("preserves earlier metadata when duplicate completion hits a pending list display column", async () => {
        const pendingTemplateNameError = Object.assign(
            new Error("The column `eformsign_doc.template_name` does not exist"),
            {
                code: "P2022",
                meta: { column: "eformsign_doc.template_name" },
            },
        );
        eformsignDocModel.updateMany
            .mockResolvedValueOnce({ count: 0 })
            .mockRejectedValueOnce(pendingTemplateNameError)
            .mockResolvedValueOnce({ count: 1 });
        eformsignDocModel.findFirst.mockResolvedValue({ id: 1 });

        const result = await repository.claimCompletionStatus("branch-1", {
            documentId: "doc-1",
            statusType: "050",
            statusDetail: "완료",
            stepType: "05",
            stepIndex: "1",
            stepName: "이용자",
            expired: false,
            documentName: "제공기록지",
            templateName: "템플릿",
        });

        expect(result).toBe("duplicate");
        expect(eformsignDocModel.updateMany).toHaveBeenNthCalledWith(3, {
            where: { id: 1, branchId: "branch-1" },
            data: { documentName: "제공기록지" },
        });
    });

    it("does not expose foreign client names or phones from an existing document reference", async () => {
        const clients = [
            { id: 55, branchId: "branch-1", name: "Local client", phone: "01011111111", endDate: new Date("2026-12-21T00:00:00.000Z") },
            { id: 99, branchId: "branch-2", name: "Foreign client", phone: "01099999999", endDate: new Date("2026-12-22T00:00:00.000Z") },
        ];
        const clientFindMany = jest.fn(async ({ where }: { where: { branchId?: string; id: { in: number[] } } }) =>
            clients.filter((client) => where.id.in.includes(client.id)
                && (!where.branchId || client.branchId === where.branchId)));
        eformsignDocModel.findMany.mockResolvedValue(clients.map((client) => ({
            documentId: `doc-${client.id}`,
            clientId: client.id,
            stepRecipientName: "",
            documentKind: "contract",
            serviceRecordCase: null,
        })));
        repository = new SbEformsignDocRepository({
            eformsign_doc: eformsignDocModel,
            client: { findMany: clientFindMany },
            employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
        } as unknown as PrismaService);

        const result = await repository.findClientNamesByBranch("branch-1");

        expect(result).toEqual([
            { documentId: "doc-55", clientId: 55, clientName: "Local client", clientPhone: "01011111111", providerName: null, clientEndDate: "2026-12-21" },
            { documentId: "doc-99", clientId: 99, clientName: "삭제된 고객", clientPhone: null, providerName: null, clientEndDate: null },
        ]);
        expect(clientFindMany).toHaveBeenCalledWith({
            where: { branchId: "branch-1", id: { in: [55, 99] } },
            select: { id: true, name: true, phone: true, endDate: true },
        });
    });

    it("keeps schedule scalars, selects provider name and branch, and uses the first schedule per client", async () => {
        const scheduleFindMany = jest.fn().mockResolvedValue([
            { clientId: 55, branchId: "branch-1", primaryEmployee: { name: "Newest provider", branchId: "branch-1" } },
            { clientId: 55, branchId: "branch-1", primaryEmployee: { name: "Older provider", branchId: "branch-1" } },
        ]);
        const clients = [
            { id: 55, name: "Scheduled client", phone: null, endDate: null },
            { id: 56, name: "Unscheduled client", phone: null, endDate: null },
        ];
        eformsignDocModel.findMany.mockResolvedValueOnce(clients.map(({ id }) => ({
            documentId: `doc-${id}`,
            clientId: id,
            stepRecipientName: "",
            documentKind: "contract",
            serviceRecordCase: null,
        }))).mockResolvedValueOnce([]);
        repository = new SbEformsignDocRepository({
            eformsign_doc: eformsignDocModel,
            client: { findMany: jest.fn().mockResolvedValue(clients) },
            employee_schedule: { findMany: scheduleFindMany },
        } as unknown as PrismaService);

        const result = await repository.findClientNamesByBranch("branch-1");

        expect(result.map(({ documentId, providerName }) => [documentId, providerName])).toEqual([
            ["doc-55", "Newest provider"],
            ["doc-56", null],
        ]);
        expect(scheduleFindMany.mock.calls).toStrictEqual([[{
            where: { clientId: { in: [55, 56] }, branchId: "branch-1", replaced: false },
            include: {
                primaryEmployee: { select: { name: true, branchId: true } },
            },
            orderBy: { id: "desc" },
        }]]);
    });

    it("gives the client's end date only to the client's current contract, not to an older one", async () => {
        const listed = [
            { documentId: "contract-new", clientId: 55, stepRecipientName: "", documentKind: "contract", serviceRecordCase: null },
            { documentId: "contract-old", clientId: 55, stepRecipientName: "", documentKind: "contract", serviceRecordCase: null },
        ];
        // The current-contract lookup reads the same table newest first
        // (createdDate desc), so the newer contract comes back first.
        const currentLookupRows = [
            { clientId: 55, documentId: "contract-new", documentKind: "contract", serviceRecordCaseId: null, templateId: "template-1" },
            { clientId: 55, documentId: "contract-old", documentKind: "contract", serviceRecordCaseId: null, templateId: "template-1" },
        ];
        eformsignDocModel.findMany.mockImplementation(async ({ where }: { where: { serviceRecordCaseId?: null } }) =>
            where.serviceRecordCaseId === null ? currentLookupRows : listed);
        repository = new SbEformsignDocRepository({
            eformsign_doc: eformsignDocModel,
            client: {
                findMany: jest.fn().mockResolvedValue([
                    { id: 55, name: "Local client", phone: "01011111111", endDate: new Date("2026-12-21T00:00:00.000Z") },
                ]),
            },
            employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
        } as unknown as PrismaService);

        const result = await repository.findClientNamesByBranch("branch-1");

        expect(result.map(({ documentId, clientEndDate }) => [documentId, clientEndDate])).toEqual([
            ["contract-new", "2026-12-21"],
            ["contract-old", null],
        ]);
    });

    it("uses the service record mom name for snapshot document client summaries", async () => {
        const clientFindMany = jest.fn().mockResolvedValue([
            { id: 55, name: "고객 원본명", phone: "01000006621" },
        ]);
        const scheduleFindMany = jest.fn().mockResolvedValue([]);
        eformsignDocModel.findMany.mockResolvedValue([
            {
                documentId: "service-record-doc-1",
                clientId: 55,
                stepRecipientName: "인천 아이미래로",
                documentKind: "service_record_snapshot",
                serviceRecordCase: { momName: "정다라" },
            },
        ]);
        repository = new SbEformsignDocRepository({
            eformsign_doc: eformsignDocModel,
            client: { findMany: clientFindMany },
            employee_schedule: { findMany: scheduleFindMany },
        } as unknown as PrismaService);

        const result = await repository.findClientNamesByBranch("branch-1");

        expect(eformsignDocModel.findMany).toHaveBeenCalledWith({
            where: {
                branchId: "branch-1",
                permanentPurgeRequestedAt: null,
            },
            select: {
                documentId: true,
                clientId: true,
                stepRecipientName: true,
                documentKind: true,
                serviceRecordCase: { select: { momName: true } },
            },
        });
        expect(result).toEqual([
            {
                documentId: "service-record-doc-1",
                clientId: 55,
                clientName: "정다라",
                clientPhone: "01000006621",
                providerName: null,
                clientEndDate: null,
            },
        ]);
    });

    it("keeps orphaned completed documents visible after their client is deleted", async () => {
        const clientFindMany = jest.fn().mockResolvedValue([]);
        const scheduleFindMany = jest.fn().mockResolvedValue([]);
        eformsignDocModel.findMany.mockResolvedValue([
            {
                documentId: "service-record-doc-orphan",
                clientId: null,
                stepRecipientName: "전자문서 수신자",
                documentKind: "service_record_snapshot",
                serviceRecordCase: { momName: "보존된 산모명" },
            },
        ]);
        repository = new SbEformsignDocRepository({
            eformsign_doc: eformsignDocModel,
            client: { findMany: clientFindMany },
            employee_schedule: { findMany: scheduleFindMany },
        } as unknown as PrismaService);

        const result = await repository.findClientNamesByBranch("branch-1");

        expect(result).toEqual([
            {
                documentId: "service-record-doc-orphan",
                clientId: null,
                clientName: "보존된 산모명",
                clientPhone: null,
                providerName: null,
                clientEndDate: null,
            },
        ]);
        expect(clientFindMany).not.toHaveBeenCalled();
        expect(scheduleFindMany).not.toHaveBeenCalled();
    });
});
