// These business regressions model the explicit legacy/no-authority dependency.
// Real authority SQL and paired writer denials run in eformsign-contract-authority-writers.spec.ts.
jest.mock("infrastructure/database/utils/eformsign-contract-authority", () => ({
    ...jest.requireActual("infrastructure/database/utils/eformsign-contract-authority"),
    discoverAuthorityClientIds: jest.fn().mockResolvedValue([]),
    assertAuthorityPointerWrite: jest.fn().mockResolvedValue(undefined),
    assertNoUnresolvedAuthorityForDocuments: jest.fn().mockResolvedValue(undefined),
}));

import { isDeepStrictEqual } from "node:util";
import { type ArgumentsHost, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { isContractSendRequired } from "application/utils/current-contract-document";
import { findManyFrom } from "../utils/prisma-where-evaluator";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";
import { isPrismaTransactionBudgetExceeded } from "infrastructure/database/prisma-error.utils";
import { PrismaService } from "infrastructure/database/prisma.service";
import { PrismaExceptionFilter } from "infrastructure/filters/prisma-exception.filter";
import { ClientEntity } from "domain/entities/client.entity";
import { clearSchemaCapabilityCache } from "infrastructure/database/schema-capabilities";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { clientAgentTargetVersion } from "application/usecases/client/client-agent-target";
import {
    buildClientListWhere,
    clientListTabWhere,
    getClientListDateRanges,
} from "domain/repositories/client.repository.interface";

describe("SbClientRepository", () => {
    // ============================================
    // Test Fixtures & Setup
    // ============================================
    
    const createMockPrismaClient = () => ({
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        delete: jest.fn(),
        deleteMany: jest.fn(),
    });

    const createClientRow = (overrides = {}) => ({
        id: 1,
        name: "John Doe",
        address: "Incheon",
        phone: "010-1111-2222",
        type: "A",
        duration: 15,
        fullPrice: "100000",
        grant: "50000",
        actualPrice: "50000",
        startDate: new Date("2024-01-01T00:00:00.000Z"),
        endDate: new Date("2024-06-01T00:00:00.000Z"),
        careCenter: true,
        voucherClient: false,
        birthday: "900101",
        serviceStatus: "completed",
        bookingConfirmedAt: new Date("2024-01-01"),
        breastPump: true,
        eDocId: null,
        dueDate: null,
        ...overrides,
    });

    const createClientEntity = (overrides = {}) => ClientEntity.create({
        name: "Test Client",
        address: "Test Address",
        phone: "010-0000-1111",
        type: "B",
        duration: 123,
        fullPrice: "120000",
        grant: "60000",
        actualPrice: "60000",
        startDate: new Date("2024-02-01T00:00:00.000Z"),
        endDate: new Date("2024-08-01T00:00:00.000Z"),
        careCenter: false,
        voucherClient: true,
        birthday: "950315",
        serviceStatus: "waiting",
        breastPump: false,
        eDocId: null,
        dueDate: null,
        birthDate: null,
        ...overrides,
    }, KR_BUILTIN_CALENDAR);

    const branchId = "org-1";

    let clientModel: ReturnType<typeof createMockPrismaClient>;
    let pageClientModel: Pick<typeof clientModel, "findMany" | "count">;
    let transactionCaseModel: { findMany: jest.Mock };
    let auditEventModel: { findMany: jest.Mock };
    let eformsignDocModel: { findMany: jest.Mock };
    let transactionQueryRaw: jest.Mock;
    let prisma: PrismaService;
    let repository: SbClientRepository;

    beforeEach(() => {
        // hasColumn() memoizes per (table, column) in a module-level cache, so it
        // must be cleared between tests — otherwise a column-absent test run
        // before a column-present test (or vice versa) would leak its cached
        // answer and silently pass/fail for the wrong reason.
        clearSchemaCapabilityCache();
        clientModel = createMockPrismaClient();
        pageClientModel = { findMany: jest.fn(), count: jest.fn() };
        transactionCaseModel = { findMany: jest.fn().mockResolvedValue([]) };
        auditEventModel = { findMany: jest.fn().mockResolvedValue([]) };
        eformsignDocModel = { findMany: jest.fn().mockResolvedValue([]) };
        transactionQueryRaw = jest.fn()
            .mockResolvedValueOnce([{ id: 1 }])
            .mockResolvedValue([{ count: 0 }]);
        prisma = {
            client: clientModel,
            eformsign_doc: eformsignDocModel,
            service_record_case: transactionCaseModel,
            admin_audit_event: auditEventModel,
            $queryRawUnsafe: jest.fn().mockResolvedValue([{ exists: true }]),
            $transaction: jest.fn(async (
                callback: (transaction: unknown) => Promise<unknown>,
                options?: { isolationLevel: string },
            ) =>
                callback({
                    client: options?.isolationLevel === "RepeatableRead" ? pageClientModel : clientModel,
                    service_record_case: transactionCaseModel,
                    admin_audit_event: auditEventModel,
                    $queryRaw: transactionQueryRaw,
                    $queryRawUnsafe: prisma.$queryRawUnsafe,
                })),
        } as unknown as PrismaService;
        repository = new SbClientRepository(prisma);
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    // ============================================
    // findById
    // ============================================
    describe("findById", () => {
        describe("given a valid client id exists", () => {
            it("should return the mapped ClientEntity", async () => {
                // Arrange
                const row = createClientRow();
                clientModel.findFirst.mockResolvedValue(row);

                // Act
                const result = await repository.findById(branchId, 1);

                // Assert
                expect(clientModel.findFirst).toHaveBeenCalledTimes(1);
                expect(clientModel.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 1, branchId: branchId, deletedAt: null },
                    select: expect.any(Object),
                }));
                expect(result).toBeInstanceOf(ClientEntity);
                expect(result).toMatchObject({
                    id: 1,
                    name: "John Doe",
                    address: "Incheon",
                    careCenter: true,
                    birthday: "900101",
                    serviceStatus: "completed",
                    breastPump: true,
                });
            });
        });

        describe("given a client whose smsAutomationEnabled is false", () => {
            it("selects the column and maps the stored false onto the entity", async () => {
                clientModel.findFirst.mockResolvedValue(createClientRow({ smsAutomationEnabled: false }));

                const result = await repository.findById(branchId, 1);

                const { select } = clientModel.findFirst.mock.calls[0][0];
                expect(select).toMatchObject({ smsAutomationEnabled: true });
                expect(result?.smsAutomationEnabled).toBe(false);
            });
        });

        describe("given a client id does not exist", () => {
            it("should return null", async () => {
                // Arrange
                clientModel.findFirst.mockResolvedValue(null);

                // Act
                const result = await repository.findById(branchId, 999);

                // Assert
                expect(clientModel.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 999, branchId: branchId, deletedAt: null },
                    select: expect.any(Object),
                }));
                expect(result).toBeNull();
            });
        });
    });

    // ============================================
    // findAll
    // ============================================
    describe("findAll", () => {
        describe("given clients exist in the database", () => {
            it("should return all clients as ClientEntity array", async () => {
                // Arrange
                const rows = [
                    createClientRow({ id: 1, name: "John" }),
                    createClientRow({ id: 2, name: "Jane" }),
                ];
                clientModel.findMany.mockResolvedValue(rows);

                // Act
                const result = await repository.findAll(branchId);

                // Assert
                expect(clientModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { branchId: branchId, deletedAt: null },
                    select: expect.any(Object),
                }));
                expect(result).toHaveLength(2);
                expect(result[0]).toBeInstanceOf(ClientEntity);
                expect(result[0]).toMatchObject({ id: 1, name: "John" });
                expect(result[1]).toMatchObject({ id: 2, name: "Jane" });
            });
        });

        describe("given no clients exist", () => {
            it("should return an empty array", async () => {
                // Arrange
                clientModel.findMany.mockResolvedValue([]);

                // Act
                const result = await repository.findAll(branchId);

                // Assert
                expect(result).toEqual([]);
            });
        });
    });

    // ============================================
    // findAllPaginated
    // ============================================
    describe("findAllPaginated", () => {
        describe("given a failed list transaction", () => {
            function filterPrismaError(error: Prisma.PrismaClientKnownRequestError) {
                const response = {
                    locals: {},
                    status: jest.fn().mockReturnThis(),
                    json: jest.fn(),
                    setHeader: jest.fn(),
                };
                const host = {
                    switchToHttp: () => ({
                        getRequest: () => ({ method: "GET" }),
                        getResponse: () => response,
                    }),
                } as ArgumentsHost;

                new PrismaExceptionFilter().catch(error, host);
                return response;
            }

            it("marks and rethrows P2028 so the filter responds with dependency unavailable", async () => {
                const error = new Prisma.PrismaClientKnownRequestError("transaction timed out", {
                    code: "P2028",
                    clientVersion: "test",
                });
                jest.mocked(prisma.$transaction).mockRejectedValueOnce(error);

                await expect(repository.findAllPaginated(branchId, 1, 10)).rejects.toBe(error);
                expect(isPrismaTransactionBudgetExceeded(error)).toBe(true);

                const response = filterPrismaError(error);
                expect(response.status).toHaveBeenCalledWith(503);
                expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: "DEPENDENCY_UNAVAILABLE" }));
            });

            it.each([
                ["P2002", new Prisma.PrismaClientKnownRequestError("unique constraint", { code: "P2002", clientVersion: "test" })],
                ["a plain Error", new Error("unexpected failure")],
            ])("rethrows %s without marking it", async (_label, error) => {
                jest.mocked(prisma.$transaction).mockRejectedValueOnce(error);

                await expect(repository.findAllPaginated(branchId, 1, 10)).rejects.toBe(error);
                expect(isPrismaTransactionBudgetExceeded(error)).toBe(false);
            });

            it("keeps the filter response at 500 for an unmarked P2028", () => {
                const error = new Prisma.PrismaClientKnownRequestError("transaction timed out", {
                    code: "P2028",
                    clientVersion: "test",
                });

                const response = filterPrismaError(error);
                expect(response.status).toHaveBeenCalledWith(500);
                expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: "INTERNAL_ERROR" }));
            });
        });

        it("reads page, count and completion in one repeatable-read transaction when there are no latches", async () => {
            const now = new Date("2026-12-09T14:59:59.000Z");
            pageClientModel.findMany.mockResolvedValue([createClientRow({ id: 7 }), createClientRow({ id: 3 })]);
            pageClientModel.count.mockResolvedValue(4);
            transactionCaseModel.findMany.mockResolvedValue([{ clientId: 7, completedAt: null, status: "IN_PROGRESS" }]);

            const result = await repository.findAllPaginated(branchId, 1, 20, undefined, "active", now);

            expect(prisma.$transaction).toHaveBeenCalledTimes(1);
            expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "RepeatableRead" });
            expect(pageClientModel.findMany).toHaveBeenCalledTimes(1);
            expect(pageClientModel.count).toHaveBeenCalledTimes(1);
            expect(pageClientModel.count).toHaveBeenCalledWith({ where: pageClientModel.findMany.mock.calls[0]?.[0].where });
            expect(transactionCaseModel.findMany).toHaveBeenCalledTimes(1);
            expect(transactionCaseModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ branchId, clientId: { in: [7, 3] } }),
            }));
            expect(clientModel.findMany).not.toHaveBeenCalled();
            expect(clientModel.count).not.toHaveBeenCalled();
            expect(result.data.map(({ id }) => id)).toEqual([7, 3]);
            expect(result.total).toBe(4);
            expect(result.recordCompletion).toEqual(new Map([[7, "incomplete"]]));
            expect(auditEventModel.findMany).toHaveBeenCalledTimes(1);
            expect(auditEventModel.findMany).toHaveBeenCalledWith({
                where: { branchId, action: "client.service_record_completion", targetType: "client" },
                select: { targetId: true },
            });
        });

        describe("completion latch reads", () => {
            const branchLatchQuery = {
                where: { branchId, action: "client.service_record_completion", targetType: "client" },
                select: { targetId: true },
            };
            const now = new Date("2026-12-09T03:00:00.000Z");

            beforeEach(() => {
                Object.assign(prisma, { admin_audit_event: { findMany: jest.fn().mockResolvedValue([]) } });
            });

            afterEach(() => {
                expect(prisma.admin_audit_event.findMany).not.toHaveBeenCalled();
            });

            it.each([
                {
                    label: "noncanonical targets",
                    targets: ["007", "7.0", "001", "83", "malformed", null],
                    whereIds: [7, 7, 1, 83, NaN],
                    expected: new Map([[9, "complete"], [7, "incomplete"]]),
                },
                {
                    label: "a canonical target alongside noncanonical targets",
                    targets: ["007", "7.0", "7", "001", "83", "malformed", null],
                    whereIds: [7, 7, 7, 1, 83, NaN],
                    expected: new Map([[9, "complete"], [7, "latched"]]),
                },
            ])("reads once and preserves the completion map for $label on a nonempty filtered page", async ({
                targets, whereIds, expected,
            }) => {
                const rows = targets.map((targetId) => ({ targetId }));
                auditEventModel.findMany.mockImplementation(async ({ where }: Prisma.admin_audit_eventFindManyArgs) => {
                    const targetId = where?.targetId;
                    const targetIds = typeof targetId === "object" ? targetId?.in : undefined;
                    return Array.isArray(targetIds)
                        ? rows.filter((row) => row.targetId !== null && targetIds.includes(row.targetId))
                        : rows;
                });
                pageClientModel.findMany.mockResolvedValue([
                    createClientRow({ id: 9 }), createClientRow({ id: 7 }), createClientRow({ id: 1 }),
                ]);
                pageClientModel.count.mockResolvedValue(3);
                transactionCaseModel.findMany.mockResolvedValue([
                    { clientId: 9, completedAt: now, status: "READY_TO_FINALIZE" },
                    { clientId: 7, completedAt: null, status: "IN_PROGRESS" },
                ]);

                const result = await repository.findAllPaginated(branchId, 1, 10, undefined, "completed", now);

                expect(result.data.map(({ id }) => id)).toEqual([9, 7, 1]);
                expect(result.recordCompletion).toEqual(expected);
                const where = {
                    branchId,
                    deletedAt: null,
                    AND: [clientListTabWhere("completed", branchId, new Date("2026-12-09T00:00:00.000Z"), undefined, whereIds)],
                };
                expect(pageClientModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                    where, skip: 0, take: 10, orderBy: { id: "desc" },
                }));
                expect(pageClientModel.count).toHaveBeenCalledWith({ where });
                expect(auditEventModel.findMany).toHaveBeenCalledTimes(1);
                expect(auditEventModel.findMany).toHaveBeenCalledWith(branchLatchQuery);
            });

            it("reads page-scoped latches once for a nonempty all tab", async () => {
                auditEventModel.findMany.mockResolvedValue([{ targetId: "7" }]);
                pageClientModel.findMany.mockResolvedValue([createClientRow({ id: 7 }), createClientRow({ id: 1 })]);
                pageClientModel.count.mockResolvedValue(2);
                transactionCaseModel.findMany.mockResolvedValue([{ clientId: 7, completedAt: null, status: "IN_PROGRESS" }]);

                const result = await repository.findAllPaginated(branchId, 1, 10, undefined, "all", now);

                expect(result.recordCompletion).toEqual(new Map([[7, "latched"]]));
                expect(auditEventModel.findMany).toHaveBeenCalledTimes(1);
                expect(auditEventModel.findMany).toHaveBeenCalledWith({
                    where: {
                        branchId, action: "client.service_record_completion", targetType: "client",
                        targetId: { in: ["7", "1"] },
                    },
                    select: { targetId: true },
                });
            });

            it("reads branch-scoped latches once for an empty filtered page", async () => {
                auditEventModel.findMany.mockResolvedValue([{ targetId: "7" }]);
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(1);

                const result = await repository.findAllPaginated(branchId, 2, 10, undefined, "completed", now);

                expect(result.recordCompletion).toEqual(new Map());
                expect(transactionCaseModel.findMany).not.toHaveBeenCalled();
                expect(auditEventModel.findMany).toHaveBeenCalledTimes(1);
                expect(auditEventModel.findMany).toHaveBeenCalledWith(branchLatchQuery);
            });

            it("restricts both the page and its count to the given clients", async () => {
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(0);

                await repository.findAllPaginated(branchId, 1, 10, undefined, "all", now, [3, 5]);

                const where = expect.objectContaining({ branchId, AND: [{ id: { in: [3, 5] } }] });
                expect(pageClientModel.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
                expect(pageClientModel.count).toHaveBeenCalledWith({ where });
            });

            it("skips latch reads for an empty all page", async () => {
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(0);

                const result = await repository.findAllPaginated(branchId, 1, 10, undefined, "all", now);

                expect(result.recordCompletion).toEqual(new Map());
                expect(transactionCaseModel.findMany).not.toHaveBeenCalled();
                expect(auditEventModel.findMany).toHaveBeenCalledTimes(0);
            });
        });

        it.each([
            ["2026-12-09T14:59:59.000Z", "2026-12-09"],
            ["2026-12-09T15:00:00.000Z", "2026-12-10"],
        ])("uses %s to bound the active tab at Korean day %s", async (instant, today) => {
            pageClientModel.findMany.mockResolvedValue([]);
            pageClientModel.count.mockResolvedValue(0);

            await repository.findAllPaginated(branchId, 1, 20, undefined, "active", new Date(instant));

            const where = pageClientModel.findMany.mock.calls[0]?.[0].where;
            expect(JSON.stringify(where)).toContain(`"endDate":{"gte":"${today}T00:00:00.000Z"}`);
        });

        describe("given page 1 with limit 10 and no search", () => {
            it("should return paginated result with correct metadata", async () => {
                // Arrange
                const rows = [
                    createClientRow({ id: 1, name: "John" }),
                    createClientRow({ id: 2, name: "Jane" }),
                ];
                pageClientModel.findMany.mockResolvedValue(rows);
                pageClientModel.count.mockResolvedValue(15);

                // Act
                const result = await repository.findAllPaginated(branchId, 1, 10);

                // Assert
                expect(pageClientModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { branchId: branchId, deletedAt: null },
                    skip: 0,
                    take: 10,
                    orderBy: { id: "desc" },
                    select: expect.any(Object),
                }));
                expect(pageClientModel.count).toHaveBeenCalledWith({
                    where: { branchId: branchId, deletedAt: null },
                });
                expect(result).toEqual({
                    data: expect.arrayContaining([
                        expect.objectContaining({ id: 1, name: "John" }),
                        expect.objectContaining({ id: 2, name: "Jane" }),
                    ]),
                    total: 15,
                    page: 1,
                    limit: 10,
                    totalPages: 2,
                    recordCompletion: new Map(),
                });
            });
        });

        describe("given page 2 with limit 10", () => {
            it("should calculate correct skip offset", async () => {
                // Arrange
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(25);

                // Act
                await repository.findAllPaginated(branchId, 2, 10);

                // Assert
                expect(pageClientModel.findMany).toHaveBeenCalledWith(
                    expect.objectContaining({
                        skip: 10,
                        take: 10,
                    })
                );
            });
        });

        describe("given page 3 with limit 5", () => {
            it("should calculate correct skip offset for different page sizes", async () => {
                // Arrange
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(100);

                // Act
                await repository.findAllPaginated(branchId, 3, 5);

                // Assert
                expect(pageClientModel.findMany).toHaveBeenCalledWith(
                    expect.objectContaining({
                        skip: 10, // (3-1) * 5 = 10
                        take: 5,
                    })
                );
            });
        });

        describe("given a search term", () => {
            it("should apply search filter to name, address, and phone", async () => {
                // Arrange
                pageClientModel.findMany.mockResolvedValue([createClientRow()]);
                pageClientModel.count.mockResolvedValue(1);

                const expectedWhere = {
                    OR: [
                        { name: { contains: "John", mode: "insensitive" } },
                        { address: { contains: "John", mode: "insensitive" } },
                        { phone: { contains: "John", mode: "insensitive" } },
                    ],
                    branchId: branchId,
                    deletedAt: null,
                };

                // Act
                const result = await repository.findAllPaginated(branchId, 1, 10, "John");

                // Assert
                expect(pageClientModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: expectedWhere,
                    skip: 0,
                    take: 10,
                    orderBy: { id: "desc" },
                    select: expect.any(Object),
                }));
                expect(pageClientModel.count).toHaveBeenCalledWith({ where: expectedWhere });
                expect(result.data).toHaveLength(1);
                expect(result.total).toBe(1);
            });
        });

        it("treats whitespace-only search as an ordinary branch-scoped query", async () => {
            pageClientModel.findMany.mockResolvedValue([]);
            pageClientModel.count.mockResolvedValue(0);

            await repository.findAllPaginated(branchId, 1, 10, "   ");

            expect(pageClientModel.findMany).toHaveBeenCalledTimes(1);
            expect(pageClientModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { branchId, deletedAt: null },
            }));
            expect(pageClientModel.count).toHaveBeenCalledWith({ where: { branchId, deletedAt: null } });
        });

        it("applies the effective status tab to both rows and total", async () => {
            pageClientModel.findMany.mockResolvedValue([]);
            pageClientModel.count.mockResolvedValue(51);

            const result = await repository.findAllPaginated(branchId, 1, 50, "Kim", "active");
            const listWhere = pageClientModel.findMany.mock.calls[0]?.[0]?.where;

            expect(listWhere).toEqual({
                branchId,
                deletedAt: null,
                OR: [
                    { name: { contains: "Kim", mode: "insensitive" } },
                    { address: { contains: "Kim", mode: "insensitive" } },
                    { phone: { contains: "Kim", mode: "insensitive" } },
                ],
                AND: [clientListTabWhere("active", branchId, getClientListDateRanges().todayStart)],
            });
            expect(pageClientModel.count).toHaveBeenCalledWith({ where: listWhere });
            expect(result.total).toBe(51);
            expect(result.totalPages).toBe(2);
        });

        it.each(["completed", "terminated"] as const)(
            "uses the effective status predicate for the %s tab",
            async (tab) => {
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(1);

                await repository.findAllPaginated(branchId, 1, 10, undefined, tab);

                expect(pageClientModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: {
                        branchId,
                        deletedAt: null,
                        AND: [clientListTabWhere(tab, branchId, getClientListDateRanges().todayStart)],
                    },
                }));
            },
        );

        it("matches Korean initials against the complete branch candidate set before paginating", async () => {
            clientModel.findMany
                .mockResolvedValueOnce([
                    {
                        id: 7,
                        name: "김현아",
                        address: "서울",
                        phone: "010-1234-5678",
                        phoneNormalized: "01012345678",
                    },
                    {
                        id: 8,
                        name: "박서준",
                        address: "서울",
                        phone: "010-9999-9999",
                        phoneNormalized: "01099999999",
                    },
                ]);
            pageClientModel.findMany.mockResolvedValueOnce([createClientRow({ id: 7, name: "김현아" })]);
            pageClientModel.count.mockResolvedValue(1);

            await repository.findAllPaginated(branchId, 1, 10, "ㄱㅎ", "all");

            expect(clientModel.findMany.mock.calls[0]?.[0]).toEqual({
                where: { branchId, deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    address: true,
                    phone: true,
                    phoneNormalized: true,
                },
            });
            expect(pageClientModel.findMany.mock.calls[0]?.[0]?.where).toEqual({
                branchId,
                deletedAt: null,
                AND: [{ id: { in: [7] } }],
            });
        });

        it("normalizes +82 phone searches without widening the branch candidate query", async () => {
            clientModel.findMany
                .mockResolvedValueOnce([
                    {
                        id: 7,
                        name: "Kim",
                        address: "Seoul",
                        phone: "010-1234-5678",
                        phoneNormalized: "01012345678",
                    },
                ]);
            pageClientModel.findMany.mockResolvedValueOnce([createClientRow({ id: 7, name: "Kim" })]);
            pageClientModel.count.mockResolvedValue(1);

            await repository.findAllPaginated(branchId, 1, 10, "+82 10 1234 5678", "all");

            expect(clientModel.findMany.mock.calls[0]?.[0]?.where).toEqual({ branchId, deletedAt: null });
            expect(pageClientModel.findMany.mock.calls[0]?.[0]?.where).toEqual({
                branchId,
                deletedAt: null,
                AND: [{ id: { in: [7] } }],
            });
        });

        it("treats a short digit query starting with 82 as local digits, not a country code", async () => {
            clientModel.findMany
                .mockResolvedValueOnce([
                    { id: 1, name: "A", address: "Seoul", phone: "010-1234-5678", phoneNormalized: "01012345678" },
                    { id: 2, name: "B", address: "Seoul", phone: "010-8212-0000", phoneNormalized: "01082120000" },
                    { id: 3, name: "C", address: "Seoul", phone: "010-5555-0120", phoneNormalized: "01055550120" },
                ]);
            pageClientModel.findMany.mockResolvedValueOnce([createClientRow({ id: 2, name: "B" })]);
            pageClientModel.count.mockResolvedValue(1);

            await repository.findAllPaginated(branchId, 1, 10, "8212", "all");

            expect(pageClientModel.findMany.mock.calls[0]?.[0]?.where).toEqual({
                branchId,
                deletedAt: null,
                AND: [{ id: { in: [2] } }],
            });
        });

        describe("given no results found", () => {
            it("should return empty data with zero totals", async () => {
                // Arrange
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(0);

                // Act
                const result = await repository.findAllPaginated(branchId, 1, 10);

                // Assert
                expect(result).toEqual({
                    data: [],
                    total: 0,
                    page: 1,
                    limit: 10,
                    totalPages: 0,
                    recordCompletion: new Map(),
                });
            });
        });

        describe("given total is exact multiple of limit", () => {
            it("should calculate totalPages correctly", async () => {
                // Arrange
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(20);

                // Act
                const result = await repository.findAllPaginated(branchId, 1, 10);

                // Assert
                expect(result.totalPages).toBe(2);
            });
        });

        describe("given total is not exact multiple of limit", () => {
            it("should round up totalPages", async () => {
                // Arrange
                pageClientModel.findMany.mockResolvedValue([]);
                pageClientModel.count.mockResolvedValue(21);

                // Act
                const result = await repository.findAllPaginated(branchId, 1, 10);

                // Assert
                expect(result.totalPages).toBe(3);
            });
        });
    });

    describe("getListSummary", () => {
        const countCallsFor = (where: Prisma.clientWhereInput) =>
            clientModel.count.mock.calls.filter(([args]) => isDeepStrictEqual(args.where, where)).length;

        afterEach(() => {
            jest.useRealTimers();
        });

        it.each([
            { scenario: "ordinary search", search: "Kim", usesFallback: false },
            { scenario: "Korean initial search", search: "ㄱㅎ", usesFallback: true },
            { scenario: "phone search", search: "+82 10 1234 5678", usesFallback: true },
        ])("uses one base count for the total and all tab with $scenario", async ({ search, usesFallback }) => {
            const candidateScope = { branchId, deletedAt: null };
            const matchingClient = createClientRow({ id: 7, name: "김현아", phone: "010-1234-5678" });
            clientModel.findMany.mockResolvedValue([matchingClient, createClientRow({ id: 8 })]);
            // Distinct results model a change between two reads of the same predicate.
            clientModel.count.mockImplementation(async () => clientModel.count.mock.calls.length);

            const result = await repository.getListSummary(branchId, search);

            const baseWhere = usesFallback
                ? { ...candidateScope, AND: [{ id: { in: [matchingClient.id] } }] }
                : buildClientListWhere(branchId, search);
            expect({
                total: result.total,
                baseCountCalls: countCallsFor(baseWhere),
                countCalls: clientModel.count.mock.calls.length,
                selectCalls: clientModel.count.mock.calls.length
                    + auditEventModel.findMany.mock.calls.length
                    + clientModel.findMany.mock.calls.length,
            }).toEqual({
                total: result.byTab.all,
                baseCountCalls: 1,
                countCalls: 11,
                selectCalls: usesFallback ? 13 : 12,
            });
            expect(auditEventModel.findMany).toHaveBeenCalledTimes(1);
            expect(clientModel.findMany).toHaveBeenCalledTimes(usesFallback ? 1 : 0);
            if (usesFallback) {
                expect(clientModel.findMany.mock.calls[0]?.[0]?.where).toEqual(candidateScope);
            }
        });

        it("uses Korea date boundaries for due months and inclusive active service ends", async () => {
            jest.useFakeTimers().setSystemTime(new Date("2026-09-30T15:00:00.000Z"));
            clientModel.count.mockResolvedValue(2);

            const result = await repository.getListSummary(branchId, "Kim");

            expect(result).toEqual({
                total: 2,
                byTab: {
                    all: 2,
                    pre_booking: 2,
                    waiting: 2,
                    replacement_requested: 2,
                    active: 2,
                    completed: 2,
                    record_incomplete: 2,
                    terminated: 2,
                },
                dueDate: { thisMonth: 2, nextMonth: 2 },
                serviceEnd: { count: 2, from: "2026-10-01", to: "2026-10-04" },
            });

            const countArgs = clientModel.count.mock.calls.map(([args]) => args as { where: Record<string, unknown> });
            expect(countArgs).toHaveLength(11);
            expect(countArgs.every(({ where }) => where["branchId"] === branchId)).toBe(true);
            expect(countArgs.some(({ where }) => {
                const predicates = [where, ...(Array.isArray(where["AND"]) ? where["AND"] : [])] as Array<Record<string, unknown>>;
                return predicates.some((predicate) => {
                    const dueDate = predicate["dueDate"] as { gte?: Date; lt?: Date } | undefined;
                    return dueDate?.gte?.toISOString() === "2026-10-01T00:00:00.000Z"
                        && dueDate.lt?.toISOString() === "2026-11-01T00:00:00.000Z";
                });
            })).toBe(true);
            const serviceEndCount = countArgs.find(({ where }) => {
                const containsServiceEndRange = (value: unknown): boolean => {
                    if (Array.isArray(value)) return value.some(containsServiceEndRange);
                    if (!value || typeof value !== "object") return false;

                    const record = value as Record<string, unknown>;
                    const endDate = record["endDate"];
                    if (endDate && typeof endDate === "object") {
                        const endDateFilter = endDate as Record<string, unknown>;
                        return endDateFilter["gte"] instanceof Date
                            && endDateFilter["lt"] instanceof Date
                            && endDateFilter["gte"].toISOString() === "2026-10-01T00:00:00.000Z"
                            && endDateFilter["lt"].toISOString() === "2026-10-05T00:00:00.000Z";
                    }

                    return Object.values(record).some(containsServiceEndRange);
                };

                return containsServiceEndRange(where);
            });
            expect(serviceEndCount?.where).toMatchObject({
                branchId,
                AND: [
                    {
                        AND: [
                            clientListTabWhere("active", branchId, new Date("2026-10-01T00:00:00.000Z")),
                            {
                                endDate: {
                                    gte: new Date("2026-10-01T00:00:00.000Z"),
                                    lt: new Date("2026-10-05T00:00:00.000Z"),
                                },
                            },
                        ],
                    },
                ],
            });
        });

        it("agrees with tabs and the ending list for overdue, early-completed and latched clients", async () => {
            const now = new Date("2026-12-09T03:00:00.000Z");
            jest.useFakeTimers().setSystemTime(now);
            const row = (id: number, end: string, completedAt: Date | null) => createClientRow({
                id, branchId, deletedAt: null, serviceStatus: "active",
                startDate: new Date("2026-12-01"), endDate: new Date(end),
                serviceRecordCases: [{ branchId, babyId: null, status: "IN_PROGRESS", completedAt }],
            });
            const rows = [
                row(1, "2026-12-08", null),
                row(2, "2026-12-11", now),
                row(3, "2026-12-11", null),
                row(4, "2026-12-11", null),
            ];
            auditEventModel.findMany.mockResolvedValue([{ targetId: "4" }]);
            const findMany = findManyFrom(rows);
            const count = async (args: Parameters<typeof findMany>[0]) => (await findMany(args)).length;
            clientModel.findMany.mockImplementation(findMany);
            clientModel.count.mockImplementation(count);
            pageClientModel.findMany.mockImplementation(findMany);
            pageClientModel.count.mockImplementation(count);

            const [summary, active, completed, recordIncomplete, ending] = await Promise.all([
                repository.getListSummary(branchId),
                repository.findAllPaginated(branchId, 1, 10, undefined, "active", now),
                repository.findAllPaginated(branchId, 1, 10, undefined, "completed", now),
                repository.findAllPaginated(branchId, 1, 10, undefined, "record_incomplete", now),
                repository.findEndingWithinDays(branchId, 3, now),
            ]);

            expect(active.data.map(({ id }) => id)).toEqual([3]);
            // Row 1 ended with an open record: 기록 미완료, not 완료. Row 4 is latched, so it stays 완료.
            expect(recordIncomplete.data.map(({ id }) => id)).toEqual([1]);
            expect(completed.data.map(({ id }) => id)).toEqual([2, 4]);
            expect(summary.byTab).toMatchObject({
                active: active.total,
                completed: completed.total,
                record_incomplete: recordIncomplete.total,
            });
            // The two past-end tabs partition the rows the old completed tab held (1, 2, 4).
            expect(summary.byTab.completed + summary.byTab.record_incomplete).toBe(3);
            expect(summary.byTab.all).toBe(4);
            expect(ending.map(({ id }) => id)).toEqual([3]);
            expect(summary.serviceEnd.count).toBe(1);
        });

        it("keeps stale stored statuses in the same completed tab as the summary before lazy writeback", async () => {
            jest.useFakeTimers().setSystemTime(new Date("2026-10-01T00:00:00.000Z"));
            pageClientModel.findMany.mockResolvedValue([
                createClientRow({
                    id: 9,
                    serviceStatus: "active",
                    startDate: new Date("2026-09-01T00:00:00.000Z"),
                    endDate: new Date("2026-09-30T00:00:00.000Z"),
                }),
            ]);
            pageClientModel.count.mockResolvedValue(1);
            clientModel.count.mockResolvedValue(1);

            const list = await repository.findAllPaginated(branchId, 1, 10, undefined, "completed");
            const listWhere = pageClientModel.findMany.mock.calls[0]?.[0]?.where;
            const todayStart = new Date("2026-10-01T00:00:00.000Z");

            await repository.getListSummary(branchId);
            const summaryCountArgs = clientModel.count.mock.calls.map(([args]) => args as { where: Record<string, unknown> });
            const containsEndDateBefore = (value: unknown): boolean => {
                if (Array.isArray(value)) return value.some(containsEndDateBefore);
                if (!value || typeof value !== "object") return false;

                const record = value as Record<string, unknown>;
                const endDate = record["endDate"];
                if (endDate && typeof endDate === "object") {
                    const endDateFilter = endDate as Record<string, unknown>;
                    if (
                        endDateFilter["lt"] instanceof Date
                        && endDateFilter["lt"].toISOString() === "2026-10-01T00:00:00.000Z"
                    ) {
                        return true;
                    }
                }

                return Object.values(record).some(containsEndDateBefore);
            };
            const completedSummaryWhere = summaryCountArgs.find(({ where }) => {
                return containsEndDateBefore(where);
            })?.where;

            expect(list.data[0]?.serviceStatus).toBe("active");
            expect(listWhere).toEqual({
                branchId,
                deletedAt: null,
                AND: [clientListTabWhere("completed", branchId, todayStart)],
            });
            expect(completedSummaryWhere).toEqual({
                branchId,
                deletedAt: null,
                AND: [clientListTabWhere("completed", branchId, todayStart)],
            });
            expect(clientModel.update).not.toHaveBeenCalled();
            expect(clientModel.updateMany).not.toHaveBeenCalled();
        });

        it("does not reuse a summary count across branches", async () => {
            const search = "same search";
            clientModel.count.mockImplementation(async ({ where }: { where: Prisma.clientWhereInput }) =>
                Number(where.branchId === "branch-a"));

            const first = await repository.getListSummary("branch-a", search);
            const empty = await repository.getListSummary("branch-b", search);

            expect(first).toMatchObject({ total: 1, byTab: { all: 1 } });
            expect(empty).toMatchObject({ total: 0, byTab: { all: 0 } });
            const countArgs = clientModel.count.mock.calls.map(([args]) => args as { where: Record<string, unknown> });
            expect(countArgs.some(({ where }) => where["branchId"] === "branch-a")).toBe(true);
            expect(countArgs.some(({ where }) => where["branchId"] === "branch-b")).toBe(true);
            expect(countArgs.filter(({ where }) => where["branchId"] === "branch-a")).toHaveLength(11);
            expect(countArgs.filter(({ where }) => where["branchId"] === "branch-b")).toHaveLength(11);
            expect(countCallsFor(buildClientListWhere("branch-a", search))).toBe(1);
            expect(countCallsFor(buildClientListWhere("branch-b", search))).toBe(1);
        });
    });

    // ============================================
    // create
    // ============================================
    describe("create", () => {
        const createTransaction = () => ({
            $queryRawUnsafe: jest.fn().mockResolvedValue([{ exists: true }]),
            client: {
                create: jest.fn(),
            },
        });

        describe("given a valid ClientEntity", () => {
            it("should persist client with correct data mapping", async () => {
                // Arrange
                const entity = createClientEntity();
                const createdRow = createClientRow({
                    id: 5,
                    name: "Test Client",
                });
                clientModel.create.mockResolvedValue(createdRow);

                // Act
                const result = await repository.create(branchId, entity);

                // Assert
                expect(clientModel.create).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({
                        name: "Test Client",
                        address: "Test Address",
                        phone: "010-0000-1111",
                        type: "B",
                        duration: 123,
                        fullPrice: "120000",
                        grant: "60000",
                        actualPrice: "60000",
                        startDate: new Date("2024-02-01T00:00:00.000Z"),
                        endDate: new Date("2024-08-01T00:00:00.000Z"),
                        careCenter: false,
                        voucherClient: true,
                        birthday: "950315",
                        serviceStatus: "pre_booking",
                        bookingConfirmedAt: null,
                        breastPump: false,
                        eDocId: null,
                        dueDate: null,
                        birthDate: null,
                        branchId: branchId,
                    }),
                    select: expect.any(Object),
                }));
                expect(result).toBeInstanceOf(ClientEntity);
                expect(result.id).toBe(5);
            });
        });

        it("runs cold schema capability probes on the supplied transaction connection", async () => {
            const entity = createClientEntity();
            const transaction = createTransaction();
            transaction.client.create.mockResolvedValue(createClientRow({
                id: 15,
                name: "Test Client",
            }));

            await repository.create(branchId, entity, transaction as never);

            expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
            expect(transaction.$queryRawUnsafe).toHaveBeenCalledTimes(3);
        });

        describe("given entity with a birthDate", () => {
            it("should persist and return birthDate", async () => {
                // Arrange
                const birthDate = new Date("2026-08-05T00:00:00.000Z");
                const entity = createClientEntity({ birthDate });
                const createdRow = createClientRow({
                    id: 8,
                    birthDate,
                });
                clientModel.create.mockResolvedValue(createdRow);

                // Act
                const result = await repository.create(branchId, entity);

                // Assert
                expect(clientModel.create).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({
                        birthDate,
                    }),
                    select: expect.any(Object),
                }));
                expect(result.birthDate).toEqual(birthDate);
            });
        });

        describe("given entity with null optional fields", () => {
            it("should handle null values correctly", async () => {
                // Arrange
                const entity = createClientEntity({
                    address: null,
                    phone: null,
                    type: null,
                    birthday: null,
                    serviceStatus: null,
                });
                const createdRow = createClientRow({
                    id: 6,
                    address: null,
                    phone: null,
                    type: null,
                    birthday: null,
                    serviceStatus: null,
                });
                clientModel.create.mockResolvedValue(createdRow);

                // Act
                const result = await repository.create(branchId, entity);

                // Assert
                expect(clientModel.create).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({
                        address: null,
                        phone: null,
                        type: null,
                        birthday: null,
                        serviceStatus: "pre_booking",
                        bookingConfirmedAt: null,
                    }),
                    select: expect.any(Object),
                }));
                expect(result.address).toBeNull();
            });
        });

        it("creates the client and initial employee schedule in one nested write", async () => {
            const entity = createClientEntity();
            clientModel.create.mockResolvedValue({
                ...createClientRow({ id: 9, name: "Test Client" }),
                employeeSchedules: [{ id: 44 }],
            });

            const result = await repository.createWithInitialSchedule(branchId, entity, {
                primaryEmployeeId: 5,
                secondaryEmployeeId: 6,
                workAddress: "Test Address",
                startDate: new Date("2024-02-01T00:00:00.000Z"),
                endDate: new Date("2024-08-01T00:00:00.000Z"),
            });

            expect(clientModel.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    branchId,
                    employeeSchedules: {
                        create: {
                            branchId,
                            primaryEmployeeId: 5,
                            secondaryEmployeeId: 6,
                            workAddress: "Test Address",
                            startDate: new Date("2024-02-01T00:00:00.000Z"),
                            endDate: new Date("2024-08-01T00:00:00.000Z"),
                            replaced: false,
                        },
                    },
                }),
                select: expect.objectContaining({
                    employeeSchedules: expect.any(Object),
                }),
            }));
            expect(result.client.id).toBe(9);
            expect(result.scheduleId).toBe(44);
        });

        it("keeps initial-schedule schema probes on the supplied transaction connection", async () => {
            const entity = createClientEntity();
            const transaction = createTransaction();
            transaction.client.create.mockResolvedValue({
                ...createClientRow({ id: 16, name: "Test Client" }),
                employeeSchedules: [{ id: 45 }],
            });

            await repository.createWithInitialSchedule(branchId, entity, {
                primaryEmployeeId: 5,
                secondaryEmployeeId: null,
                workAddress: "Test Address",
                startDate: new Date("2024-02-01T00:00:00.000Z"),
                endDate: new Date("2024-08-01T00:00:00.000Z"),
            }, transaction as never);

            expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
            expect(transaction.$queryRawUnsafe).toHaveBeenCalledTimes(3);
        });
    });

    // ============================================
    // update
    // ============================================
    describe("update", () => {
        describe("given an existing ClientEntity with changes", () => {
            it("should update client with correct data mapping", async () => {
                // Arrange
                const entity = new ClientEntity(
                    7,
                    "Updated Name",
                    "Updated Address",
                    "010-3333-4444",
                    "C",
                    6,
                    "60000",
                    "30000",
                    "30000",
                    new Date("2024-03-01T00:00:00.000Z"),
                    new Date("2024-09-01T00:00:00.000Z"),
                    true,
                    false,
                    "880520",
                    "in_progress",
                    true,
                    null,
                );
                const updatedRow = createClientRow({
                    id: 7,
                    name: "Updated Name",
                });
                clientModel.updateMany.mockResolvedValue({ count: 1 });
                clientModel.findFirst.mockResolvedValue(updatedRow);

                // Act
                const result = await repository.update(branchId, entity);

                // Assert
                expect(clientModel.updateMany).toHaveBeenCalledWith({
                    where: { id: 7, branchId: branchId, deletedAt: null },
                    data: {
                        name: "Updated Name",
                        address: "Updated Address",
                        phone: "010-3333-4444",
                        phoneNormalized: "01033334444",
                        type: "C",
                        duration: 6,
                        fullPrice: "60000",
                        grant: "30000",
                        actualPrice: "30000",
                        startDate: new Date("2024-03-01T00:00:00.000Z"),
                        endDate: new Date("2024-09-01T00:00:00.000Z"),
                        careCenter: true,
                        voucherClient: false,
                        birthday: "880520",
                        serviceStatus: "in_progress",
                        breastPump: true,
                        suppressGreetingSms: false,
                        eDocId: null,
                        dueDate: null,
                        birthDate: null,
                        areaId: null,
                        allowSaturdayService: false,
                        allowSundayService: false,
                        allowHolidayService: false,
                    },
                });
                expect(clientModel.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 7, branchId: branchId },
                    select: expect.any(Object),
                }));
                expect(result).toBeInstanceOf(ClientEntity);
                expect(result.id).toBe(7);
            });
        });

        describe("given an existing ClientEntity with a birthDate", () => {
            it("should update client birthDate", async () => {
                // Arrange
                const birthDate = new Date("2026-08-05T00:00:00.000Z");
                const entity = new ClientEntity(
                    7,
                    "Updated Name",
                    "Updated Address",
                    "010-3333-4444",
                    "C",
                    6,
                    "60000",
                    "30000",
                    "30000",
                    new Date("2024-03-01T00:00:00.000Z"),
                    new Date("2024-09-01T00:00:00.000Z"),
                    true,
                    false,
                    "880520",
                    "in_progress",
                    true,
                    null,
                    null,
                    null,
                    null,
                    null,
                    false,
                    birthDate,
                );
                const updatedRow = createClientRow({
                    id: 7,
                    name: "Updated Name",
                    birthDate,
                });
                clientModel.updateMany.mockResolvedValue({ count: 1 });
                clientModel.findFirst.mockResolvedValue(updatedRow);

                // Act
                const result = await repository.update(branchId, entity);

                // Assert
                expect(clientModel.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 7, branchId: branchId, deletedAt: null },
                    data: expect.objectContaining({
                        birthDate,
                    }),
                }));
                expect(result.birthDate).toEqual(birthDate);
            });
        });

        describe("given entity with breastPump toggled", () => {
            it("should correctly update breastPump field", async () => {
                // Arrange
                const entity = new ClientEntity(
                    8, "Client", null, null, null, null,
                    null, null, null, null, null, false, false,
                    null, null, true, null, // breastPump = true, eDocId = null
                );
                const updatedRow = createClientRow({ id: 8, breastPump: true });
                clientModel.updateMany.mockResolvedValue({ count: 1 });
                clientModel.findFirst.mockResolvedValue(updatedRow);

                // Act
                await repository.update(branchId, entity);

                // Assert
                expect(clientModel.updateMany).toHaveBeenCalledWith({
                    where: { id: 8, branchId: branchId, deletedAt: null },
                    data: expect.objectContaining({
                        breastPump: true,
                    }),
                });
            });
        });
    });

    describe("approval-bound update", () => {
        const createTransaction = () => ({
            $queryRaw: jest.fn().mockResolvedValue([]),
            $queryRawUnsafe: jest.fn().mockResolvedValue([{ exists: true }]),
            client: {
                findFirst: jest.fn(),
                updateMany: jest.fn(),
            },
        });

        it("locks the branch-owned row before comparing and mutating", async () => {
            const row = createClientRow({ id: 42, branchId });
            const transaction = createTransaction();
            transaction.client.findFirst
                .mockResolvedValueOnce(row)
                .mockResolvedValueOnce({ ...row, name: "Updated" });
            transaction.client.updateMany.mockResolvedValue({ count: 1 });
            const current = ClientEntity.reconstitute(
                row.id, row.name, row.address, row.phone, row.type, row.duration,
                row.fullPrice, row.grant, row.actualPrice, row.startDate, row.endDate,
                row.careCenter, row.voucherClient, row.birthday, row.dueDate,
                row.serviceStatus, row.breastPump, row.eDocId, null, null, branchId,
                false, null,
            );

            const result = await repository.updateIfTargetVersion(
                branchId,
                row.id,
                clientAgentTargetVersion(current),
                { name: "Updated" },
                KR_BUILTIN_CALENDAR,
                transaction as never,
            );

            expect(transaction.$queryRaw).toHaveBeenCalledTimes(1);
            expect(transaction.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: row.id, branchId, deletedAt: null },
                data: expect.objectContaining({ name: "Updated" }),
            }));
            expect(result).toMatchObject({ id: row.id, name: "Updated" });
        });

        it("does not mutate when the locked row no longer matches the approved target", async () => {
            const row = createClientRow({ id: 43, branchId, name: "Changed" });
            const transaction = createTransaction();
            transaction.client.findFirst.mockResolvedValue(row);

            const result = await repository.updateIfTargetVersion(
                branchId,
                row.id,
                "stale-target-version",
                { name: "Should not persist" },
                KR_BUILTIN_CALENDAR,
                transaction as never,
            );

            expect(result).toBeNull();
            expect(transaction.$queryRaw).toHaveBeenCalledTimes(1);
            expect(transaction.client.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("automatic service-status CAS", () => {
        const now = new Date("2026-12-09T03:00:00.000Z");
        const facts = (serviceStatus: string, dates: { startDate?: Date; endDate?: Date } = {}) => ({
            serviceStatus,
            startDate: new Date("2026-12-01"),
            endDate: new Date("2026-12-20"),
            bookingConfirmedAt: new Date("2026-11-25"),
            ...dates,
        });
        const record = (completedAt: Date | null) => ({ clientId: 1, status: "AWAITING_COMPLETION", completedAt });
        const createTransaction = () => ({
            $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
            client: {
                findFirst: jest.fn().mockResolvedValue(facts("waiting")),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
        });
        let tx: ReturnType<typeof createTransaction>;

        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(now);
            tx = createTransaction();
            (prisma.$transaction as jest.Mock).mockImplementation(async (callback) => callback(tx));
        });

        afterEach(() => jest.useRealTimers());

        it("allows stored pre_booking to move after confirmation-derived recomputation", async () => {
            tx.client.findFirst.mockResolvedValue(facts("pre_booking", { startDate: new Date("2026-12-10") }));
            expect(await repository.updateServiceStatusIfCurrent(branchId, 1, "pre_booking", "waiting")).toBe("updated");
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: 1, branchId, serviceStatus: "pre_booking", deletedAt: null },
                data: { serviceStatus: "waiting" },
            });
        });
        it("updates only when the branch and observed status still match", async () => {
            const result = await repository.updateServiceStatusIfCurrent(
                branchId,
                1,
                "waiting",
                "active",
            );

            expect(result).toBe("updated");
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: 1, branchId, serviceStatus: "waiting", deletedAt: null },
                data: { serviceStatus: "active" },
            });
        });

        it("returns stale when the expected status no longer matches", async () => {
            tx.client.updateMany.mockResolvedValue({ count: 0 });

            const result = await repository.updateServiceStatusIfCurrent(
                branchId,
                1,
                "waiting",
                "active",
            );

            expect(result).toBe("stale");
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: 1, branchId, serviceStatus: "waiting", deletedAt: null },
                data: { serviceStatus: "active" },
            });
        });

        it.each(["terminated", "replacement_requested"])(
            "rejects automatic movement from manual %s before touching the database",
            async (manualStatus) => {
                const result = await repository.updateServiceStatusIfCurrent(
                    branchId,
                    1,
                    manualStatus,
                    "active",
                );

                expect(result).toBe("stale");
                expect(prisma.$transaction).not.toHaveBeenCalled();
                expect(clientModel.updateMany).not.toHaveBeenCalled();
                expect(tx.client.updateMany).not.toHaveBeenCalled();
            },
        );

        it("returns stale for a missing or wrong-branch client without an unscoped write", async () => {
            tx.client.findFirst.mockResolvedValue(null);

            await expect(repository.updateServiceStatusIfCurrent(
                "wrong-branch",
                999,
                "waiting",
                "active",
            )).resolves.toBe("stale");

            expect(tx.client.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 999, branchId: "wrong-branch", deletedAt: null },
            }));
            expect(clientModel.updateMany).not.toHaveBeenCalled();
            expect(tx.client.updateMany).not.toHaveBeenCalled();
        });

        it("refuses a late first generation after a newer background generation has won", async () => {
            tx.client.findFirst
                .mockResolvedValueOnce(facts("waiting"))
                .mockResolvedValueOnce(facts("active"));

            await expect(repository.updateServiceStatusIfCurrent(
                branchId,
                1,
                "waiting",
                "active",
            )).resolves.toBe("updated");
            await expect(repository.updateServiceStatusIfCurrent(
                branchId,
                1,
                "waiting",
                "completed",
            )).resolves.toBe("stale");
            expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
        });

        it("rejects queued completion when a case was reopened without changing the stored status", async () => {
            clientModel.updateMany.mockResolvedValue({ count: 1 });
            tx.client.findFirst.mockResolvedValue(facts("active"));
            tx.service_record_case.findMany.mockResolvedValue([record(now), record(null)]);

            await expect(repository.updateServiceStatusIfCurrent(branchId, 1, "active", "completed")).resolves.toBe("stale");

            expect(tx.client.updateMany).not.toHaveBeenCalled();
            expect(clientModel.updateMany).not.toHaveBeenCalled();
        });

        it("locks the client before re-reading its facts and closed cases, then writes once", async () => {
            tx.client.findFirst.mockResolvedValue(facts("active"));
            tx.service_record_case.findMany.mockResolvedValue([record(now), record(now)]);

            await expect(repository.updateServiceStatusIfCurrent(branchId, 1, "active", "completed")).resolves.toBe("updated");

            expect(prisma.$transaction).toHaveBeenCalledTimes(1);
            expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
            expect(tx.$queryRaw).toHaveBeenCalledWith(expect.arrayContaining([
                expect.stringContaining('FROM "client"'),
                expect.stringContaining('AND "branch_id" ='),
                expect.stringContaining('::uuid AND "deleted_at" IS NULL'),
                expect.stringContaining("FOR UPDATE"),
            ]), 1, branchId);
            expect(tx.client.findFirst).toHaveBeenCalledTimes(1);
            expect(tx.service_record_case.findMany).toHaveBeenCalledTimes(1);
            const callOrder = [tx.$queryRaw, tx.client.findFirst, tx.service_record_case.findMany, tx.client.updateMany]
                .flatMap((mock) => mock.mock.invocationCallOrder);
            expect(callOrder).toEqual([...callOrder].sort((left, right) => left - right));
            expect(tx.service_record_case.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ branchId, clientId: { in: [1] } }),
            }));
            expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: 1, branchId, serviceStatus: "active", deletedAt: null },
                data: { serviceStatus: "completed" },
            });
            expect(clientModel.updateMany).not.toHaveBeenCalled();
        });

        it("stops before reading cases when the stored status moved to terminated", async () => {
            tx.client.findFirst.mockResolvedValue(facts("terminated"));

            await expect(repository.updateServiceStatusIfCurrent(branchId, 1, "active", "completed")).resolves.toBe("stale");

            expect(tx.service_record_case.findMany).not.toHaveBeenCalled();
            expect(tx.client.updateMany).not.toHaveBeenCalled();
        });

        it("stops before reading cases when the client was removed or soft-deleted", async () => {
            tx.$queryRaw.mockResolvedValue([]);
            tx.client.findFirst.mockResolvedValue(null);

            await expect(repository.updateServiceStatusIfCurrent(branchId, 1, "active", "completed")).resolves.toBe("stale");

            expect(tx.client.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 1, branchId, deletedAt: null },
            }));
            expect(tx.service_record_case.findMany).not.toHaveBeenCalled();
            expect(tx.client.updateMany).not.toHaveBeenCalled();
        });

        it.each([
            ["open", null],
            ["closed", now],
        ] as const)("rejects a queued completed-to-active repair when an overdue case is %s", async (_state, completedAt) => {
            tx.client.findFirst.mockResolvedValue(facts("completed", { endDate: new Date("2026-12-08") }));
            tx.service_record_case.findMany.mockResolvedValue([record(completedAt)]);

            await expect(repository.updateServiceStatusIfCurrent(branchId, 1, "completed", "active")).resolves.toBe("stale");
            expect(tx.client.updateMany).not.toHaveBeenCalled();
        });

        it("does not open a transaction for an automatic transition into a manual status", async () => {
            await expect(repository.updateServiceStatusIfCurrent(branchId, 1, "active", "terminated")).resolves.toBe("stale");

            expect(prisma.$transaction).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // birth_date deploy-window gating (mirrors area_id/supportsAreaId)
    // ============================================
    describe("given the birth_date column does not exist yet (pre-migration deploy window)", () => {
        const mockColumnExists = (missingColumns: string[]) => {
            (prisma.$queryRawUnsafe as jest.Mock).mockImplementation(
                (_sql: string, _table: string, column: string) =>
                    Promise.resolve([{ exists: !missingColumns.includes(column) }]),
            );
        };

        it("omits birthDate from the select so findById does not reference the missing column", async () => {
            mockColumnExists(["birth_date"]);
            clientModel.findFirst.mockResolvedValue(createClientRow({ id: 1 }));

            await repository.findById(branchId, 1);

            const { select } = clientModel.findFirst.mock.calls[0][0];
            expect(select).not.toHaveProperty("birthDate");
            expect(select).toMatchObject({ areaId: true });
        });

        it("strips birthDate from the create payload so client.create does not send the missing column", async () => {
            mockColumnExists(["birth_date"]);
            const entity = createClientEntity({ birthDate: new Date("1995-03-15T00:00:00.000Z") });
            clientModel.create.mockResolvedValue(createClientRow({ id: 10 }));

            await repository.create(branchId, entity);

            const { data } = clientModel.create.mock.calls[0][0];
            expect(data).not.toHaveProperty("birthDate");
        });

        it("strips birthDate from the update payload so client.updateMany does not send the missing column", async () => {
            mockColumnExists(["birth_date"]);
            const entity = new ClientEntity(
                11, "Client", null, null, null, null, null, null, null,
                null, null, false, false, null, null, true, null,
                null, null, null, null, false,
                new Date("1995-03-15T00:00:00.000Z"),
            );
            clientModel.updateMany.mockResolvedValue({ count: 1 });
            clientModel.findFirst.mockResolvedValue(createClientRow({ id: 11 }));

            await repository.update(branchId, entity);

            const { data } = clientModel.updateMany.mock.calls[0][0];
            expect(data).not.toHaveProperty("birthDate");
        });
    });

    describe("given the birth_date column exists (post-migration)", () => {
        it("includes birthDate in the select and create/update payloads", async () => {
            const entity = createClientEntity({ birthDate: new Date("1995-03-15T00:00:00.000Z") });
            clientModel.create.mockResolvedValue(createClientRow({ id: 12, birthDate: new Date("1995-03-15T00:00:00.000Z") }));

            await repository.create(branchId, entity);

            const { data, select } = clientModel.create.mock.calls[0][0];
            expect(data).toHaveProperty("birthDate", new Date("1995-03-15T00:00:00.000Z"));
            expect(select).toMatchObject({ birthDate: true });
        });
    });

    // ============================================
    // Korean-calendar windows (digest, /clients/filtered, PWA reminders)
    // ============================================
    // 2026-09-30T16:30:00Z is 2026-10-01 01:30 in Korea; the server runs in UTC, so a
    // runtime-local "today" would still be 2026-09-30. 2026-10-01T03:00:00Z is the control
    // where both readings already agree. Both must produce the same Korean-date window.
    const KST_EARLY_MORNING = new Date("2026-09-30T16:30:00.000Z");
    const KST_MORNING_CONTROL = new Date("2026-10-01T03:00:00.000Z");
    const INSTANTS: Array<[string, Date]> = [
        ["2026-09-30T16:30:00Z (01:30 KST next day)", KST_EARLY_MORNING],
        ["2026-10-01T03:00:00Z (control)", KST_MORNING_CONTROL],
    ];

    describe.each(INSTANTS)("Korean calendar window at %s", (_label, now) => {
        it("findStartingWithinDays spans Korean today through today + N days, last day included", async () => {
            clientModel.findMany.mockResolvedValue([]);

            await repository.findStartingWithinDays(branchId, 7, now);

            const { startDate } = clientModel.findMany.mock.calls[0][0].where;
            expect(startDate.gte).toEqual(new Date("2026-10-01T00:00:00.000Z"));
            expect(startDate.lt).toEqual(new Date("2026-10-09T00:00:00.000Z"));
            expect(startDate.gt).toBeUndefined();
            expect(startDate.lte).toBeUndefined();
        });

        it("findEndingWithinDays spans Korean today through today + N days, last day included", async () => {
            clientModel.findMany.mockResolvedValue([]);

            await repository.findEndingWithinDays(branchId, 7, now);

            const { endDate } = clientModel.findMany.mock.calls[0][0].where;
            expect(endDate.gte).toEqual(new Date("2026-10-01T00:00:00.000Z"));
            expect(endDate.lt).toEqual(new Date("2026-10-09T00:00:00.000Z"));
        });

        it("findWithIncompleteContractsStartingWithinDays uses the same Korean window", async () => {
            clientModel.findMany.mockResolvedValue([]);

            await repository.findWithIncompleteContractsStartingWithinDays(branchId, 7, now);

            const { startDate } = clientModel.findMany.mock.calls[0][0].where;
            expect(startDate.gte).toEqual(new Date("2026-10-01T00:00:00.000Z"));
            expect(startDate.lt).toEqual(new Date("2026-10-09T00:00:00.000Z"));
        });

        it("findByStartDate / findByEndDate match the Korean calendar day of the given instant", async () => {
            clientModel.findMany.mockResolvedValue([]);

            await repository.findByStartDate(branchId, now);
            await repository.findByEndDate(branchId, now);

            const [startCall, endCall] = clientModel.findMany.mock.calls;
            expect(startCall![0].where.startDate).toEqual({
                gte: new Date("2026-10-01T00:00:00.000Z"),
                lt: new Date("2026-10-02T00:00:00.000Z"),
            });
            expect(endCall![0].where.endDate).toEqual({
                gte: new Date("2026-10-01T00:00:00.000Z"),
                lt: new Date("2026-10-02T00:00:00.000Z"),
            });
        });

        it("findByCreatedDate spans KST midnight to KST midnight of the given instant", async () => {
            clientModel.findMany.mockResolvedValue([]);

            await repository.findByCreatedDate(branchId, now);

            expect(clientModel.findMany.mock.calls[0][0].where.createdAt).toEqual({
                gte: new Date("2026-09-30T15:00:00.000Z"),
                lt: new Date("2026-10-01T15:00:00.000Z"),
            });
        });
    });

    describe("findByIds", () => {
        it("loads and maps only the requested non-deleted clients of the branch", async () => {
            const row = createClientRow({ id: 4, branchId, allowSaturdayService: true });
            pageClientModel.findMany.mockResolvedValue([row]);
            pageClientModel.count.mockResolvedValue(1);
            await repository.findAllPaginated(branchId, 1, 10);
            const { select } = pageClientModel.findMany.mock.calls[0][0];
            clientModel.findMany.mockResolvedValue([row]);

            const result = await repository.findByIds(branchId, [4, 6]);

            expect(clientModel.findMany).toHaveBeenCalledWith({
                where: { branchId, deletedAt: null, id: { in: [4, 6] } },
                select,
            });
            expect(result).toHaveLength(1);
            expect(result[0]).toBeInstanceOf(ClientEntity);
            expect(result[0]).toMatchObject({ id: 4, branchId, allowSaturdayService: true });
        });

        it("returns no clients and skips the query for an empty id list", async () => {
            await expect(repository.findByIds(branchId, [])).resolves.toEqual([]);
            expect(clientModel.findMany).not.toHaveBeenCalled();
        });
    });

    describe("findDashboardDueCandidates", () => {
        it("selects only due rule fields and includes Korean today in both date bounds", async () => {
            clientModel.findMany.mockResolvedValue([]);
            const now = new Date("2026-12-01T15:30:00.000Z");
            const today = new Date("2026-12-02T00:00:00.000Z");

            await repository.findDashboardDueCandidates(branchId, now);

            expect(clientModel.findMany).toHaveBeenCalledWith({
                where: {
                    branchId,
                    deletedAt: null,
                    OR: [{ startDate: { gte: today } }, { endDate: { gte: today } }],
                },
                select: {
                    id: true,
                    startDate: true,
                    endDate: true,
                    serviceStatus: true,
                    bookingConfirmedAt: true,
                    allowSaturdayService: true,
                    allowSundayService: true,
                    allowHolidayService: true,
                },
            });
        });
    });

    describe("findStartingWithinDays result mapping", () => {
        it("should return mapped ClientEntity array", async () => {
            clientModel.findMany.mockResolvedValue([
                createClientRow({ id: 1, name: "Client A" }),
                createClientRow({ id: 2, name: "Client B" }),
            ]);

            const result = await repository.findStartingWithinDays(branchId, 7);

            expect(result).toHaveLength(2);
            expect(result[0]).toBeInstanceOf(ClientEntity);
            expect(result[0]!.name).toBe("Client A");
        });

        it("should return empty array when nothing is in the window", async () => {
            clientModel.findMany.mockResolvedValue([]);

            await expect(repository.findStartingWithinDays(branchId, 7)).resolves.toEqual([]);
        });
    });

    // ============================================
    // Current-contract rule (digest, /clients/filtered, PWA reminders)
    // ============================================
    // These two lists must use the dashboard's rule: the CURRENT contract (newest
    // non-service-record eformsign_doc per client), never the document pinned by eDocId.
    describe("current-contract lists", () => {
        // 2026-03-17 is a Tuesday; 2026-03-20 is 3 business days out (inside the send window).
        const NOW = new Date("2026-03-17T09:00:00.000Z");
        const contractDoc = (clientId: number, statusType: string, overrides: Record<string, unknown> = {}) => ({
            clientId,
            documentId: `doc-${clientId}-${statusType}`,
            statusType,
            stepType: "02",
            stepName: "이용자 서명",
            detailPayload: null,
            permanentPurgeRequestedAt: null,
            voidedAt: null,
            documentKind: "contract",
            serviceRecordCaseId: null,
            templateId: null,
            ...overrides,
        });
        const VOIDED_AT = new Date("2026-03-10T00:00:00.000Z");
        const row = (id: number, overrides: Record<string, unknown> = {}) => createClientRow({
            id,
            name: `Client ${id}`,
            branchId,
            serviceStatus: "waiting",
            startDate: new Date("2026-03-20T00:00:00.000Z"),
            endDate: new Date("2026-04-04T00:00:00.000Z"),
            eDocId: null,
            ...overrides,
        });
        // The fake database evaluates the COMPLETE where clause the repository sends, so a
        // mutated predicate (an extra impossible condition, a flipped bound) changes the answer.
        const seedDb = (clients: unknown[], docs: unknown[] = []) => {
            clientModel.findMany.mockImplementation(findManyFrom(clients as Array<Record<string, unknown>>));
            eformsignDocModel.findMany.mockImplementation(findManyFrom(docs as Array<Record<string, unknown>>));
        };
        const ids = (clients: ClientEntity[]) => clients.map((client) => client.id).sort((a, b) => a - b);

        describe("findWithIncompleteContractsStartingWithinDays", () => {
            it("counts a client whose CURRENT contract is alive but not completed, whatever eDocId points at", async () => {
                seedDb([
                    row(1, { eDocId: null }), // live 060 contract linked only by clientId
                    row(2, { eDocId: "stale-pin" }), // pinned doc is stale; current contract is completed
                    row(3), // completed
                    row(4), // current contract rejected: nothing alive, so it is "발송 필요", not "미완료"
                    row(5), // no contract at all
                    row(6), // 040 revoke requested: alive, not completed
                    row(7), // 041 refused revoke: continues like 060
                ], [
                    contractDoc(1, "060"),
                    contractDoc(2, "050"),
                    contractDoc(3, "003"),
                    contractDoc(4, "080"),
                    contractDoc(6, "040"),
                    contractDoc(7, "041"),
                ]);

                const result = await repository.findWithIncompleteContractsStartingWithinDays(branchId, 7, NOW);

                expect(ids(result)).toEqual([1, 6, 7]);
            });

            it("judges a client by the newest contract, not an older completed one", async () => {
                // Newest first, as the lookup orders them: the re-issued contract is still unsigned.
                seedDb([row(1)], [
                    contractDoc(1, "060", { documentId: "reissued" }),
                    contractDoc(1, "050", { documentId: "older-completed" }),
                ]);

                const result = await repository.findWithIncompleteContractsStartingWithinDays(branchId, 7, NOW);

                expect(ids(result)).toEqual([1]);
            });

            it("drops a client whose NEWEST contract is voided, even with an older live one, and keeps the non-voided control", async () => {
                seedDb([row(1), row(2), row(3)], [
                    // Client 1: newest voided (code still 060 = would be alive), older one is alive too.
                    contractDoc(1, "060", { documentId: "voided-newest", voidedAt: VOIDED_AT }),
                    contractDoc(1, "060", { documentId: "older-alive" }),
                    // Client 2: control, the same newest contract without a void is still incomplete.
                    contractDoc(2, "060", { documentId: "alive-newest" }),
                    // Client 3: voided newest with a voided older one in front of an alive older one: still dead.
                    contractDoc(3, "070", { documentId: "voided-070", voidedAt: VOIDED_AT }),
                ]);

                const result = await repository.findWithIncompleteContractsStartingWithinDays(branchId, 7, NOW);

                expect(ids(result)).toEqual([2]);
            });

            it("keeps a live newest contract incomplete when only an OLDER one is voided (no skipping either way)", async () => {
                seedDb([row(1)], [
                    contractDoc(1, "060", { documentId: "newest-alive" }),
                    contractDoc(1, "060", { documentId: "older-voided", voidedAt: VOIDED_AT }),
                ]);

                const result = await repository.findWithIncompleteContractsStartingWithinDays(branchId, 7, NOW);

                expect(ids(result)).toEqual([1]);
            });

            it("ignores service-record documents and purge-requested contracts", async () => {
                seedDb([row(1), row(2)], [
                    // Client 1: the only alive-looking document is a service record, so no contract.
                    contractDoc(1, "060", { documentKind: "service_record" }),
                    // Client 2: the newest contract is purge-requested (deleted), so it is dead.
                    contractDoc(2, "060", { permanentPurgeRequestedAt: new Date("2026-03-01T00:00:00.000Z") }),
                ]);

                const result = await repository.findWithIncompleteContractsStartingWithinDays(branchId, 7, NOW);

                expect(result).toEqual([]);
            });
        });

        describe("findWithoutContractSentStartingWithinDays (발송 필요)", () => {
            const find = (clients: unknown[], docs: unknown[], now = NOW) => {
                seedDb(clients, docs);
                return repository.findWithoutContractSentStartingWithinDays(branchId, KR_BUILTIN_CALENDAR, now);
            };

            it("lists a client whose newest contract is voided as 발송 필요, even with an older signed one, and not the live control", async () => {
                const result = await find(
                    [row(1), row(2), row(3), row(4)],
                    [
                        // Client 1: newest voided (completed code) over an older completed contract.
                        contractDoc(1, "003", { documentId: "voided-newest", voidedAt: VOIDED_AT }),
                        contractDoc(1, "003", { documentId: "older-signed" }),
                        // Client 2: control, same code, not voided: contract alive, nothing to send.
                        contractDoc(2, "003"),
                        // Client 3: voided in-flight contract.
                        contractDoc(3, "060", { voidedAt: VOIDED_AT }),
                        // Client 4: live newest over an older voided one: nothing to send.
                        contractDoc(4, "060", { documentId: "newest-alive" }),
                        contractDoc(4, "060", { documentId: "older-voided", voidedAt: VOIDED_AT }),
                    ],
                );

                expect(ids(result)).toEqual([1, 3]);
            });

            it("does not treat a live 040/045 contract as not sent, even when eDocId is null", async () => {
                const result = await find(
                    [row(1, { eDocId: null }), row(2, { eDocId: null }), row(3, { eDocId: null })],
                    [contractDoc(1, "040"), contractDoc(2, "045"), contractDoc(3, "041")],
                );

                expect(result).toEqual([]);
            });

            it("counts a client whose pinned doc is stale only when the CURRENT contract is dead or absent", async () => {
                const result = await find(
                    [
                        row(1, { eDocId: "doc-1-080" }), // pinned + current contract expired
                        row(2, { eDocId: "doc-2-060-old" }), // pinned stale but current contract is live
                        row(3, { eDocId: null }), // no contract at all
                        row(4, { eDocId: "doc-4-042" }), // revoked
                        row(5, { eDocId: null }), // live contract linked only by clientId
                    ],
                    [
                        contractDoc(1, "080"),
                        contractDoc(2, "050"),
                        contractDoc(4, "042"),
                        contractDoc(5, "060"),
                    ],
                );

                expect(ids(result)).toEqual([1, 3, 4]);
            });

            it("uses the effective service status, not the stored one", async () => {
                const result = await find(
                    [
                        // Stored waiting but the service already ended: effectively completed.
                        row(1, { startDate: new Date("2026-02-01T00:00:00.000Z"), endDate: new Date("2026-03-01T00:00:00.000Z") }),
                        // Stored active but the start is still ahead: effectively waiting, inside the window.
                        row(2, { serviceStatus: "active" }),
                        // Manual statuses never need a contract sent.
                        row(3, { serviceStatus: "terminated" }),
                        row(4, { serviceStatus: "pre_booking", bookingConfirmedAt: null }),
                        // 교체 요청 keeps its stored status and still needs a contract.
                        row(5, { serviceStatus: "replacement_requested" }),
                        // Confirmed clients derive waiting even with a stale pre_booking value.
                        row(6, { serviceStatus: "pre_booking" }),
                    ],
                    [],
                );

                expect(ids(result)).toEqual([2, 5, 6]);
            });

            it("only returns clients inside the business-day send window", async () => {
                // 2026-03-26 is the 7th business day after 2026-03-17: outside the window of 6.
                const result = await find(
                    [row(1, { startDate: new Date("2026-03-25T00:00:00.000Z") }), row(2, { startDate: new Date("2026-03-26T00:00:00.000Z") })],
                    [],
                );

                expect(ids(result)).toEqual([1]);
            });

            it("lets the database predicate exclude other branches, finished and manual-status clients and allow the rest", async () => {
                const result = await find(
                    [
                        row(1), // allowed
                        row(2, { branchId: "other-branch" }), // other branch
                        row(3, { serviceStatus: null }), // NULL stored status is allowed (derived from dates)
                        row(4, { serviceStatus: "replacement_requested", endDate: null }), // keeps its stored status, allowed
                        row(5, { endDate: null }), // non-manual without an end date is effectively pre_booking
                        row(6, { startDate: null }), // no start date: never in a window
                        row(7, { startDate: new Date("2026-04-20T00:00:00.000Z"), endDate: new Date("2026-05-05T00:00:00.000Z") }), // far future start
                        row(8, { endDate: new Date("2026-03-16T00:00:00.000Z"), startDate: new Date("2026-03-01T00:00:00.000Z") }), // ended yesterday
                    ],
                    [],
                );

                expect(ids(result)).toEqual([1, 3, 4]);
            });

            it("skips a client whose dates are outside the calendar range instead of failing the request", async () => {
                // 2030 is beyond the supported years, but inside no send window: the database
                // predicate drops it before the per-client guard is even needed.
                const result = await find(
                    [row(1), row(2, { startDate: new Date("2030-01-10T00:00:00.000Z"), endDate: new Date("2030-02-10T00:00:00.000Z") })],
                    [],
                );

                expect(ids(result)).toEqual([1]);
            });

            // 2027-12-30 03:00Z: the 7-business-day lookahead runs into 2028, which the holiday
            // calendar does not support. That is only an optimisation horizon, so the list must
            // still answer (never "none") and fall back to a bound-free scan whose per-client
            // calendar guard handles the clients it cannot judge.
            describe("when the lookahead horizon is outside the supported holiday years", () => {
                const YEAR_END = new Date("2027-12-30T03:00:00.000Z");
                const yearEndRow = (id: number, overrides: Record<string, unknown> = {}) => row(id, {
                    serviceStatus: "active",
                    startDate: new Date("2027-12-20T00:00:00.000Z"),
                    endDate: new Date("2027-12-31T00:00:00.000Z"),
                    ...overrides,
                });

                it("still lists the client the dashboard counts, and skips the one it cannot judge", async () => {
                    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
                    try {
                        const result = await find(
                            [
                                yearEndRow(1), // active, no contract: counted by the dashboard
                                yearEndRow(2, { startDate: new Date("2027-12-29T00:00:00.000Z") }), // live contract below
                                yearEndRow(3, { startDate: new Date("2028-01-05T00:00:00.000Z"), endDate: new Date("2028-02-05T00:00:00.000Z") }), // beyond the supported years
                            ],
                            [contractDoc(2, "060")],
                            YEAR_END,
                        );

                        expect(ids(result)).toEqual([1]);
                        expect(clientModel.findMany.mock.calls[0][0].where.startDate).toEqual({ not: null });
                        const message = warn.mock.calls.map(([text]) => String(text)).join("\n");
                        expect(message).toContain("client ids 3");
                        expect(message).not.toContain("Client 3");
                    } finally {
                        warn.mockRestore();
                    }
                });

                it("agrees with the dashboard rule evaluated on every fixture client", async () => {
                    const clients = [yearEndRow(1), yearEndRow(2, { startDate: new Date("2027-12-29T00:00:00.000Z") })];
                    const docs = [contractDoc(2, "040")];
                    const expected = clients
                        .filter((client) => isContractSendRequired(
                            {
                                clientId: client.id,
                                now: YEAR_END,
                                serviceStatus: "active",
                                startDate: client.startDate as Date,
                                endDate: client.endDate ?? null,
                                hasActiveContractDocument: docs.some((doc) => doc.clientId === client.id),
                            },
                            KR_BUILTIN_CALENDAR,
                        ))
                        .map((client) => client.id);

                    const result = await find(clients, docs, YEAR_END);

                    expect(expected).toEqual([1]);
                    expect(ids(result)).toEqual(expected);
                });
            });

            it("narrows the query to a superset of the send window without the stored-status or eDocId pin", async () => {
                await find([], []);

                const { where } = clientModel.findMany.mock.calls[0][0];
                // 7th business day after 2026-03-17 is 2026-03-26: a start before it is inside the window.
                expect(where.startDate).toEqual({ lt: new Date("2026-03-26T00:00:00.000Z") });
                expect(where.eDocId).toBeUndefined();
                expect(JSON.stringify(where)).not.toContain("eformsignDocByEDocId");
                expect(where.OR).toEqual([
                    { serviceStatus: "replacement_requested" },
                    {
                        AND: [
                            {
                                OR: [
                                    { serviceStatus: null },
                                    { serviceStatus: { notIn: ["terminated", "replacement_requested"] } },
                                ],
                            },
                            { bookingConfirmedAt: { not: null } },
                            { endDate: { gte: new Date("2026-03-17T00:00:00.000Z") } },
                        ],
                    },
                ]);
            });

            it("counts on the Korean date at 01:30 KST, one day after the UTC date", async () => {
                // 2026-03-16T16:30Z is 2026-03-17 01:30 KST: business-day math starts from 03-17.
                await find([], [], new Date("2026-03-16T16:30:00.000Z"));

                const { where } = clientModel.findMany.mock.calls[0][0];
                expect(where.startDate).toEqual({ lt: new Date("2026-03-26T00:00:00.000Z") });
                expect(where.OR[1].AND[2]).toEqual({ endDate: { gte: new Date("2026-03-17T00:00:00.000Z") } });
            });
        });
    });

    // ============================================
    // delete
    // ============================================
    describe("delete", () => {
        beforeEach(() => {
            clientModel.deleteMany.mockResolvedValue({ count: 1 });
        });

        describe("given a valid client id", () => {
            it("should delete only the tenant-scoped client", async () => {
                // Act
                await repository.delete(branchId, 4);

                // Assert
                expect(clientModel.deleteMany).toHaveBeenCalledTimes(1);
                expect(clientModel.deleteMany).toHaveBeenCalledWith({
                    where: { id: 4, branchId: branchId },
                });
            });
        });

        describe("given different client ids", () => {
            it.each([1, 10, 100, 999])("should delete client with id %i", async (id) => {
                // Act
                await repository.delete(branchId, id);

                // Assert
                expect(clientModel.deleteMany).toHaveBeenCalledWith({
                    where: { id, branchId: branchId },
                });
            });
        });
    });
});
