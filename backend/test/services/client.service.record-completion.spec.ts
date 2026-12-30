import type { Prisma } from "@prisma/client";

import { ClientService } from "application/services/client.service";
import { ClientEntity } from "domain/entities/client.entity";
import type { ClientListPage } from "domain/repositories/client.repository.interface";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";
import { matchesWhere } from "../utils/prisma-where-evaluator";

const BRANCH_ID = "branch-1";
const NOW = new Date("2026-12-09T03:00:00.000Z");
const PAST_END = "2026-12-05";
const TODAY = "2026-12-09";
const FUTURE_END = "2026-12-20";

function confirmedClient(id: number, endDate: string, status = "active", bookingConfirmedAt: Date | null = new Date("2026-11-01")): ClientEntity {
    return new ClientEntity(
        id, `Client ${id}`, null, null, "A형", 15, null, null, null,
        new Date("2026-11-10"), new Date(endDate), false, true, null, status, false, null,
        null, null, null, BRANCH_ID, false, null, undefined, bookingConfirmedAt,
    );
}

function record(clientId: number, completedAt: Date | null = null) {
    return { clientId, completedAt, status: "AWAITING_COMPLETION" };
}

function isCompletionRead({ where }: Prisma.service_record_caseFindManyArgs): boolean {
    return where?.OR?.some((clause) => clause.babyId === null) ?? false;
}

function pageOf(clients: ClientEntity[], recordCompletion: ClientListPage["recordCompletion"] = new Map()): ClientListPage {
    return { data: clients, total: clients.length, page: 1, limit: 3, totalPages: 1, recordCompletion };
}

function createService(clients: ClientEntity[], cases: ReturnType<typeof record>[]) {
    const client = clients[0];
    const readCompletion = (query: Prisma.service_record_caseFindManyArgs) => {
        if (!isCompletionRead(query) || query.where?.branchId !== BRANCH_ID) return [];
        const clientId = query.where.clientId;
        const ids = typeof clientId === "object" && Array.isArray(clientId?.in) ? clientId.in : [];
        return cases.filter((row) => ids.includes(row.clientId));
    };
    const employeeSchedule = { findMany: jest.fn().mockResolvedValue([]) };
    const caseId = "case-1";
    const prisma = {
        employee_schedule: employeeSchedule,
        service_record_case: { findMany: jest.fn(async (query: Prisma.service_record_caseFindManyArgs) => readCompletion(query)) },
        eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
        client: { findMany: jest.fn().mockResolvedValue(clients) },
    };
    const transaction = {
        $queryRaw: jest.fn(async (query: Prisma.Sql) => [{ id: query.values.includes(caseId) ? caseId : client?.id }]),
        employee_schedule: employeeSchedule,
        service_record_case: {
            findMany: jest.fn(async (query: Prisma.service_record_caseFindManyArgs) =>
                client && query.where?.clientId === client.id && query.select?.id
                    ? [{ id: caseId }]
                    : readCompletion(query)),
            findUnique: jest.fn(),
        },
        client: {
            findUnique: jest.fn().mockResolvedValue(client ? { ...client, deletedAt: null } : null),
            findFirst: jest.fn().mockResolvedValue(client ? { endDate: client.endDate, eDocId: null } : null),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
    };
    const branchLock = {
        runExclusive: jest.fn(async (_branchId: string, work: (tx: typeof transaction) => Promise<void>) => work(transaction)),
    };
    const repository = {
        updateServiceStatusIfCurrent: jest.fn().mockResolvedValue("updated"),
        findDashboardDueCandidates: jest.fn().mockResolvedValue(clients),
        findByIds: jest.fn().mockResolvedValue(clients),
        findByIdForUpdate: jest.fn().mockResolvedValue(client),
    };
    const updateClient = jest.fn().mockResolvedValue(client);
    const lifecycle = {
        validatePeriodChange: jest.fn().mockResolvedValue(undefined),
        ensureAllForClient: jest.fn().mockResolvedValue([]),
    };
    const listPaginated = jest.fn().mockResolvedValue(pageOf(clients));
    const service = new ClientService(
        {} as never,
        { execute: jest.fn().mockResolvedValue(client) } as never,
        { execute: jest.fn().mockResolvedValue(clients) } as never,
        { execute: listPaginated } as never,
        { execute: updateClient } as never, {} as never,
        prisma as never, repository as never,
        {} as never, {} as never, {} as never, createHolidayCalendarStub(),
        undefined, undefined, lifecycle as never, undefined, undefined, undefined, undefined, branchLock as never,
    );
    const completionReads = () => prisma.service_record_case.findMany.mock.calls.filter(([query]) => isCompletionRead(query));
    return { service, prisma, repository, transaction, lifecycle, listPaginated, completionReads, updateClient };
}

describe("ClientService record completion", () => {
    beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
    afterEach(() => jest.useRealTimers());

    it.each([
        ["active", true],
        ["completed", false],
    ] as const)("shows completed with an overdue warning when the stored status is %s", async (storedStatus, writesBack) => {
        const client = confirmedClient(1, PAST_END, storedStatus);
        const { service, repository } = createService([client], [record(client.id)]);

        const [row] = await service.findAll(BRANCH_ID);

        expect(row).toMatchObject({ serviceStatus: "completed", serviceRecordOverdue: true });
        if (writesBack) {
            expect(repository.updateServiceStatusIfCurrent.mock.calls).toEqual([[BRANCH_ID, client.id, "active", "completed"]]);
        } else {
            expect(repository.updateServiceStatusIfCurrent).not.toHaveBeenCalled();
        }
    });

    it("shows the 기록 미완료 warning badge, not 완료, for an overdue client", async () => {
        const client = confirmedClient(1, PAST_END);
        const { service } = createService([client], [record(client.id)]);

        const [row] = await service.findAll(BRANCH_ID);

        expect(row).toMatchObject({ serviceStatus: "completed", serviceRecordOverdue: true });
        expect(row?.badges.filter(({ key }) => key === "service_status")).toEqual([
            expect.objectContaining({ status: "recordIncomplete", label: "기록 미완료", tone: "warning" }),
        ]);
    });

    it.each([
        ["a completed record", "complete", [record(1, NOW)]],
        ["a latched completion", "latched", [record(1)]],
        ["no record case", "none", []],
    ] as const)("keeps the 완료 badge for a past-end client with %s", async (_name, completion, cases) => {
        const clients = [confirmedClient(1, PAST_END)];
        const { service, listPaginated } = createService(clients, [...cases]);
        listPaginated.mockResolvedValue(pageOf(clients, new Map([[1, completion]])));

        const page = await service.findAllPaginated(BRANCH_ID, 1, 3);

        expect(page.data[0]).toMatchObject({ serviceStatus: "completed", serviceRecordOverdue: false });
        expect(page.data[0]?.badges.find(({ key }) => key === "service_status"))
            .toMatchObject({ status: "completed", label: "완료", tone: "success" });
    });

    it("shows the completed badge before the end date when all cases are closed and writes back the status", async () => {
        const client = confirmedClient(1, FUTURE_END);
        const { service, repository } = createService([client], [record(client.id, NOW), record(client.id, NOW)]);

        const [row] = await service.findAll(BRANCH_ID);

        expect(row).toMatchObject({ serviceStatus: "completed", serviceRecordOverdue: false });
        expect(row?.badges.find(({ key }) => key === "service_status")).toMatchObject({ status: "completed", label: "완료", tone: "success" });
        expect(repository.updateServiceStatusIfCurrent.mock.calls).toEqual([[BRANCH_ID, client.id, "active", "completed"]]);
    });

    it("keeps the date rule for a client without any cases", async () => {
        const { service } = createService([confirmedClient(1, PAST_END)], []);

        const [row] = await service.findAll(BRANCH_ID);

        expect(row).toMatchObject({ serviceStatus: "completed", serviceRecordOverdue: false });
    });

    it("does not show the overdue warning while open cases are still within the service period", async () => {
        const { service } = createService([confirmedClient(1, FUTURE_END)], [record(1)]);

        const [row] = await service.findAll(BRANCH_ID);

        expect(row).toMatchObject({ serviceStatus: "active", serviceRecordOverdue: false });
    });

    it("preserves the terminated status without an overdue warning or a write-back", async () => {
        const { service, repository } = createService([confirmedClient(1, PAST_END, "terminated")], [record(1)]);

        const [row] = await service.findAll(BRANCH_ID);

        expect(row).toMatchObject({ serviceStatus: "terminated", serviceRecordOverdue: false });
        expect(repository.updateServiceStatusIfCurrent).not.toHaveBeenCalled();
    });

    it("stops requiring contract send after the end date even when records are still open", async () => {
        const overdue = confirmedClient(1, PAST_END);
        const lastDay = confirmedClient(2, TODAY);
        const { service } = createService([overdue, lastDay], [record(overdue.id), record(lastDay.id)]);

        const [overdueRow, lastDayRow] = await service.findAll(BRANCH_ID);

        expect(overdueRow?.actionRequired).toBeNull();
        expect(overdueRow?.badges.some(({ key }) => key === "contract_required")).toBe(false);
        expect(lastDayRow?.actionRequired?.reason).toBe("발송 필요");
        expect(lastDayRow?.badges.some(({ key }) => key === "contract_required")).toBe(true);
    });

    it("loads completion once for every client id on the requested page and branch (in the repository snapshot)", async () => {
        const clients = [3, 5, 7].map((id) => confirmedClient(id, FUTURE_END));
        const { service, listPaginated, completionReads } = createService(clients, []);
        listPaginated.mockResolvedValue(pageOf(clients, new Map([[3, "incomplete"], [5, "complete"], [7, "none"]])));

        const page = await service.findAllPaginated(BRANCH_ID, 1, 3);

        expect(page.data.map(({ id }) => id)).toEqual([3, 5, 7]);
        expect(page.data.map(({ serviceStatus }) => serviceStatus)).toEqual(["active", "completed", "active"]);
        expect(completionReads()).toHaveLength(0);
    });

    it.each([
        ["completed", "incomplete", NOW, true],
        ["completed", "complete", null, false],
    ] as const)("keeps a row %s when the live cases disagree with the page snapshot", async (tab, completion, liveCompletedAt, overdue) => {
        const clients = [confirmedClient(1, PAST_END)];
        const { service, listPaginated, completionReads } = createService(clients, [record(1, liveCompletedAt)]);
        listPaginated.mockResolvedValue(pageOf(clients, new Map([[1, completion]])));

        const page = await service.findAllPaginated(BRANCH_ID, 1, 3, undefined, tab);

        expect(page.data[0]).toMatchObject({ serviceStatus: tab, serviceRecordOverdue: overdue });
        expect(completionReads()).toHaveLength(0);
    });

    it("uses the list request instant for row status and contract checks across Korean midnight", async () => {
        const beforeMidnight = new Date("2026-12-09T14:59:50.000Z");
        jest.setSystemTime(beforeMidnight);
        const clients = [confirmedClient(1, TODAY)];
        const { service, listPaginated } = createService(clients, [record(1)]);
        listPaginated.mockImplementation(async () => {
            jest.advanceTimersByTime(60_000);
            return pageOf(clients, new Map([[1, "incomplete"]]));
        });

        const page = await service.findAllPaginated(BRANCH_ID, 1, 3, undefined, "active");

        expect(listPaginated).toHaveBeenCalledWith(BRANCH_ID, 1, 3, undefined, "active", beforeMidnight);
        expect(page.data[0]).toMatchObject({
            serviceStatus: "active",
            serviceRecordOverdue: false,
            actionRequired: { reason: "발송 필요" },
            badges: expect.arrayContaining([expect.objectContaining({ key: "contract_required" })]),
        });
    });

    it("does not expose the completion map on the paginated response", async () => {
        const clients = [confirmedClient(1, PAST_END)];
        const { service, listPaginated } = createService(clients, []);
        listPaginated.mockResolvedValue(pageOf(clients, new Map([[1, "incomplete"]])));

        expect(await service.findAllPaginated(BRANCH_ID, 1, 3)).not.toHaveProperty("recordCompletion");
    });

    it.each(["findAll", "findById"] as const)("reads completion once without a snapshot in %s", async (method) => {
        const client = confirmedClient(1, PAST_END);
        const { service, completionReads } = createService([client], [record(client.id)]);

        const row = method === "findAll"
            ? (await service.findAll(BRANCH_ID))[0]
            : await service.findById(BRANCH_ID, client.id);

        expect(row).toMatchObject({ serviceStatus: "completed", serviceRecordOverdue: true });
        expect(completionReads()).toHaveLength(1);
    });

    it("excludes overdue and early-completed clients from active stats and contract reminders", async () => {
        const clients = [confirmedClient(1, PAST_END), confirmedClient(2, PAST_END), confirmedClient(3, FUTURE_END)];
        const { service, prisma } = createService(clients, [record(1), record(2), record(3, NOW)]);
        prisma.client.findMany.mockResolvedValue(clients);

        expect(await service.getStats(BRANCH_ID)).toMatchObject({ activeClients: 0, contractsNotSent: 0 });
    });

    it("keeps branch stats and the due count aligned with the active ending row", async () => {
        const clients = [
            confirmedClient(1, PAST_END),
            confirmedClient(2, "2026-12-11"),
            confirmedClient(3, "2026-12-11"),
        ];
        const { service, repository } = createService(clients, [record(1), record(2, NOW), record(3)]);
        repository.findByIds.mockImplementation(async (_branchId: string, ids: number[]) =>
            clients.filter(({ id }) => ids.includes(id)));

        const dashboard = await service.getDashboardDue(BRANCH_ID, { page: 1, limit: 10 });

        expect(dashboard.counts).toEqual({ starting: 0, ending: 1, total: 1 });
        expect(dashboard.data.map(({ id, serviceStatus }) => [id, serviceStatus])).toEqual([[3, "active"]]);
        expect(dashboard.stats.activeClients).toBe(1);
    });

    it("reads completion once for the due dashboard's counts, rows and stats", async () => {
        const client = confirmedClient(1, "2026-12-11");
        const { service, completionReads } = createService([client], [record(client.id)]);

        const dashboard = await service.getDashboardDue(BRANCH_ID, { page: 1, limit: 10 });

        expect(completionReads()).toHaveLength(1);
        expect(completionReads()[0]?.[0].where).toMatchObject({ branchId: BRANCH_ID, clientId: { in: [1] } });
        expect(dashboard).toMatchObject({
            asOf: TODAY,
            counts: { starting: 0, ending: 1, total: 1 },
            data: [{ id: client.id, serviceStatus: "active", serviceRecordOverdue: false,
                due: { group: "ending", date: "2026-12-11", businessDaysLeft: 2 } }],
            stats: { activeClients: 1, contractsNotSent: 1, contractsPendingSignature: 0,
                upcomingThisMonth: 0, upcomingNextMonth: 0 },
        });
    });

    it("alerts only for the open case whose service has not ended", async () => {
        const earlyComplete = confirmedClient(1, FUTURE_END);
        const overdue = confirmedClient(2, PAST_END);
        const active = confirmedClient(3, FUTURE_END);
        const clients = [earlyComplete, overdue, active];
        const { service, prisma } = createService(clients, [record(1, NOW), record(2), record(3)]);
        prisma.client.findMany.mockResolvedValue(clients);

        const alerts = await service.getActionRequiredAlerts(BRANCH_ID);

        expect(alerts.map(({ id, reason }) => ({ id, reason }))).toEqual([{ id: active.id, reason: "발송 필요" }]);
    });

    describe("action-required alert candidates", () => {
        const candidate = (id: number, endDate: string | null, createdAt: Date, status = "active") => ({
            ...confirmedClient(id, endDate ?? FUTURE_END, status),
            endDate: endDate === null ? null : new Date(endDate),
            createdAt,
            deletedAt: null,
        });

        const withCandidates = (rows: ReturnType<typeof candidate>[], cases: ReturnType<typeof record>[] = []) => {
            const fixture = createService([], cases);
            fixture.prisma.client.findMany.mockImplementation(async (args: {
                where: Record<string, unknown>;
                orderBy: { createdAt: "asc" | "desc" };
                take: number;
            }) => rows
                .filter((row) => matchesWhere(row, args.where))
                .sort((left, right) => args.orderBy.createdAt === "desc"
                    ? right.createdAt.getTime() - left.createdAt.getTime()
                    : left.createdAt.getTime() - right.createdAt.getTime())
                .slice(0, args.take));
            return fixture;
        };

        it("keeps twelve newer overdue clients with open cases from crowding out an older contract alert", async () => {
            const older = {
                ...candidate(1, FUTURE_END, new Date("2026-11-25"), "waiting"),
                startDate: new Date("2026-12-11"),
            };
            const overdue = Array.from({ length: 12 }, (_, index) =>
                candidate(index + 2, PAST_END, new Date(Date.UTC(2026, 10, 26 + index))));
            const { service } = withCandidates([older, ...overdue], overdue.map(({ id }) => record(id)));

            await expect(service.getActionRequiredAlerts(BRANCH_ID, 3)).resolves.toEqual([
                expect.objectContaining({ id: older.id, reason: "발송 필요" }),
            ]);
        });

        it("keeps an ended replacement request in the alerts", async () => {
            const client = candidate(1, PAST_END, NOW, "replacement_requested");
            const { service } = withCandidates([client], [record(client.id)]);

            await expect(service.getActionRequiredAlerts(BRANCH_ID, 3)).resolves.toEqual([
                expect.objectContaining({ id: client.id, reason: "교체 요청" }),
            ]);
        });

        it("keeps a contract send alert on the last day of service in Korea", async () => {
            jest.setSystemTime(new Date("2026-12-09T14:30:00.000Z")); // 23:30 KST
            const client = {
                ...candidate(1, TODAY, NOW, "active"),
                bookingConfirmedAt: NOW,
                startDate: new Date(TODAY),
            };
            const { service } = withCandidates([client], [record(client.id)]);

            await expect(service.getActionRequiredAlerts(BRANCH_ID, 3)).resolves.toEqual([
                expect.objectContaining({ id: client.id, reason: "발송 필요" }),
            ]);
        });

        it("keeps a replacement alert and excludes unbooked clients with no end date", async () => {
            const replacement = candidate(1, null, NOW, "replacement_requested");
            const ordinary = candidate(2, null, new Date("2026-12-08"));
            const { service, completionReads } = withCandidates([replacement, ordinary]);

            await expect(service.getActionRequiredAlerts(BRANCH_ID, 3)).resolves.toEqual([
                expect.objectContaining({ id: replacement.id, reason: "교체 요청" }),
            ]);
            expect(completionReads()[0]?.[0].where).toMatchObject({ clientId: { in: [replacement.id] } });
        });
    });

    describe("client status writes", () => {
        it("persists completed on a date edit when all records are submitted", async () => {
            const client = confirmedClient(1, FUTURE_END);
            const { service, transaction } = createService([client], [record(client.id, NOW)]);
            const endDate = "2026-12-21";

            await service.update(BRANCH_ID, client.id, { endDate });

            expect(transaction.client.updateMany).toHaveBeenCalledWith({
                where: { id: client.id, branchId: BRANCH_ID },
                data: expect.objectContaining({ endDate: new Date(endDate), serviceStatus: "completed" }),
            });
        });

        it("persists a supplied completed status when all records are submitted", async () => {
            const client = confirmedClient(1, FUTURE_END);
            const { service, transaction } = createService([client], [record(client.id, NOW)]);

            await service.update(BRANCH_ID, client.id, { serviceStatus: "completed" });

            expect(transaction.client.updateMany).toHaveBeenCalledWith({
                where: { id: client.id, branchId: BRANCH_ID },
                data: expect.objectContaining({ serviceStatus: "completed" }),
            });
        });

        it("resolves a replacement to completed when all records are submitted", async () => {
            const client = confirmedClient(1, FUTURE_END, "replacement_requested");
            const { service, transaction, updateClient } = createService([client], [record(client.id, NOW)]);

            await service.completeReplacement(BRANCH_ID, client.id);

            expect(updateClient).toHaveBeenCalledWith(
                BRANCH_ID, client.id, { serviceStatus: "completed" }, transaction, expect.anything(),
            );
        });

        it("confirms a booking as completed when all records are submitted", async () => {
            const client = confirmedClient(1, FUTURE_END, "pre_booking", null);
            const { service, transaction } = createService([client], [record(client.id, NOW)]);

            await service.confirmBooking(BRANCH_ID, client.id);

            expect(transaction.client.updateMany).toHaveBeenCalledWith({
                where: { id: client.id, branchId: BRANCH_ID },
                data: { bookingConfirmedAt: NOW, serviceStatus: "completed" },
            });
        });
    });

    describe("update with legacy record binding", () => {
        const allocation = {
            providers: [{ slot: 0 as const, employeeId: 7 }],
            babyCount: 2,
        };
        const binding = {
            selection: { caseId: "case-1", babyOrdinal: 1 },
            actor: { userId: "admin-1", globalRole: "admin", branchRole: "admin" },
        };

        it.each([PAST_END, FUTURE_END])("reaches period validation for an open case ending %s", async (endDate) => {
            const client = confirmedClient(1, endDate);
            const { service, lifecycle, transaction, prisma } = createService([client], [record(client.id)]);
            const stopAfterGuard = new Error("stop at period validation");
            lifecycle.validatePeriodChange.mockRejectedValue(stopAfterGuard);

            await expect(service.update(BRANCH_ID, client.id, allocation, undefined, binding)).rejects.toBe(stopAfterGuard);

            expect(lifecycle.validatePeriodChange).toHaveBeenCalledWith(
                expect.objectContaining({ branchId: BRANCH_ID, clientId: client.id }), transaction,
            );
            expect(transaction.service_record_case.findMany.mock.calls.some(([query]) => isCompletionRead(query))).toBe(true);
            expect(prisma.service_record_case.findMany).not.toHaveBeenCalled();
        });

        it("rejects a completed client before period validation even when its end date is in the future", async () => {
            const client = confirmedClient(1, FUTURE_END);
            const { service, lifecycle } = createService([client], [record(client.id, NOW)]);

            await expect(service.update(BRANCH_ID, client.id, allocation, undefined, binding)).rejects.toMatchObject({
                response: {
                    code: "REQUEST_CONFLICT",
                    errors: [{
                        pointer: "/legacyRecordBinding", code: "INVALID_VALUE",
                        detail: "서비스 기간과 현재 담당 일정이 그대로인 상태에서 기존 기록을 연결해 주세요.",
                        location: "body",
                    }],
                },
            });
            expect(lifecycle.validatePeriodChange).not.toHaveBeenCalled();
        });

        it("does not read completion on an ordinary update, including inside the write transaction", async () => {
            const client = confirmedClient(1, PAST_END);
            const { service, prisma, transaction } = createService([client], [record(client.id)]);

            await expect(service.update(BRANCH_ID, client.id, { address: "New address" })).resolves.toBe(client);

            const caseReads = [...transaction.service_record_case.findMany.mock.calls, ...prisma.service_record_case.findMany.mock.calls];
            expect(caseReads).toContainEqual([{ where: { branchId: BRANCH_ID, clientId: client.id }, select: { id: true } }]);
            expect(caseReads.some(([query]) => isCompletionRead(query))).toBe(false);
        });
    });
});
