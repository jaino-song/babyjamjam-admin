import type { Prisma } from "@prisma/client";

import {
    SERVICE_RECORD_CASE_STATUS as CASE_STATUS,
    ServiceRecordLifecycleService,
    type ServiceRecordCaseStatus,
} from "application/services/service-record-lifecycle.service";
import type { PrismaService } from "infrastructure/database/prisma.service";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

const branchId = "11111111-1111-1111-1111-111111111111";
const caseId = "22222222-2222-2222-2222-222222222222";
const clientId = 1;
const now = "2026-12-09T03:00:00.000Z";
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

function setup({
    ownerId = clientId,
    completedAt = null,
    submitted = true,
    caseStatus = CASE_STATUS.IN_PROGRESS,
    serviceStatus = "active",
    clientStartDate = "2026-11-10",
    endDate = "2026-12-20",
    secondCaseOpen = false,
    narrowClient = false,
    clientUpdateMany = true,
    caseFindMany = true,
    afterCaseUpdate,
}: {
    ownerId?: number | null;
    completedAt?: Date | null;
    submitted?: boolean;
    caseStatus?: ServiceRecordCaseStatus;
    serviceStatus?: "active" | "completed" | "terminated";
    clientStartDate?: string;
    endDate?: string;
    secondCaseOpen?: boolean;
    narrowClient?: boolean;
    clientUpdateMany?: boolean;
    caseFindMany?: boolean;
    afterCaseUpdate?: () => void;
} = {}) {
    const startDate = date("2026-11-10");
    const serviceEndDate = date(endDate);
    const discovered = { id: caseId, branchId, clientId: ownerId, status: CASE_STATUS.IN_PROGRESS };
    const freshRecord = {
        ...discovered,
        status: caseStatus,
        completedAt,
        startDate,
        endDate: serviceEndDate,
        requiredSessionCount: 1,
        momName: "산모",
        momBirth: "900101",
        babyName: "아기",
        babyBirth: "261101",
        deliveryType: "자연분만",
        babyWeight: "3.2",
        assignments: [{ employeeId: 2, schedule: { replaced: false } }],
        days: [{
            caseSessionIndex: 1,
            serviceDate: date("2026-11-10"),
            locked: submitted,
            momApproval: submitted ? "approved" : null,
        }],
    };
    let storedCase = freshRecord;
    const client = {
        findUnique: jest.fn().mockResolvedValue({ id: clientId, branchId }),
        findFirst: jest.fn().mockResolvedValue({
            id: clientId,
            deletedAt: null,
            serviceStatus,
            startDate: date(clientStartDate),
            endDate: serviceEndDate,
            bookingConfirmedAt: date("2026-11-01"),
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const transaction = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: caseId }]),
        client: {
            findUnique: client.findUnique,
            ...(!narrowClient && { findFirst: client.findFirst }),
            ...(!narrowClient && clientUpdateMany && { updateMany: client.updateMany }),
        },
        employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
        service_record_case: {
            findUnique: jest.fn().mockResolvedValue(freshRecord),
            ...(caseFindMany && {
                findMany: jest.fn(() => {
                    const cases = [{
                        clientId: storedCase.clientId,
                        completedAt: storedCase.completedAt,
                        status: storedCase.status,
                    }];
                    if (secondCaseOpen) {
                        cases.push({ clientId, completedAt: null, status: CASE_STATUS.IN_PROGRESS });
                    }
                    return Promise.resolve(cases);
                }),
            }),
            update: jest.fn(({ data }: { data: Pick<typeof freshRecord, "completedAt" | "status"> }) => {
                storedCase = { ...storedCase, ...data };
                afterCaseUpdate?.();
                return Promise.resolve(storedCase);
            }),
        },
    };
    const prisma = {
        $transaction: jest.fn((callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction)),
        client: { findUnique: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
        service_record_case: { findUnique: jest.fn().mockResolvedValue(discovered), update: jest.fn() },
    };
    const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
    return { service, prisma, transaction, client, tx: transaction as unknown as Prisma.TransactionClient };
}

describe("ServiceRecordLifecycleService client status reconciliation", () => {
    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date(now));
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("completes the client after writing its last completed case in the root transaction", async () => {
        const { service, prisma, transaction, client } = setup();

        const updated = await service.recompute(caseId);

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(client.updateMany).toHaveBeenCalledTimes(1);
        expect(client.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: clientId, branchId, serviceStatus: "active", deletedAt: null }),
            data: { serviceStatus: "completed" },
        });
        expect(transaction.service_record_case.update.mock.invocationCallOrder[0])
            .toBeLessThan(client.findFirst.mock.invocationCallOrder[0] ?? 0);
        expect(prisma.client.findUnique).not.toHaveBeenCalled();
        expect(prisma.client.findFirst).not.toHaveBeenCalled();
        expect(prisma.client.updateMany).not.toHaveBeenCalled();
        expect(updated).toBe(await transaction.service_record_case.update.mock.results[0]?.value);
        expect(updated.completedAt).toEqual(new Date(now));
    });

    it("keeps an overdue client completed when its completed case is reopened", async () => {
        const { service, client } = setup({
            completedAt: date("2026-12-04"),
            caseStatus: CASE_STATUS.READY_TO_FINALIZE,
            submitted: false,
            serviceStatus: "completed",
            endDate: "2026-12-05",
        });

        const updated = await service.recompute(caseId);

        expect(updated.completedAt).toBeNull();
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("leaves the client active when another countable case is still open", async () => {
        const { service, transaction, client } = setup({ secondCaseOpen: true });

        const updated = await service.recompute(caseId);

        expect(updated.completedAt).toEqual(new Date(now));
        expect(client.findFirst).toHaveBeenCalledTimes(1);
        expect(transaction.service_record_case.findMany).toHaveBeenCalledTimes(2);
        expect(transaction.service_record_case.findMany).toHaveBeenNthCalledWith(1, { where: { branchId, clientId }, select: { id: true } });
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        { label: "incomplete", completedAt: null, submitted: false, caseStatus: CASE_STATUS.IN_PROGRESS },
        { label: "complete", completedAt: date("2026-12-08"), submitted: true, caseStatus: CASE_STATUS.READY_TO_FINALIZE },
    ])("does not reconcile a case that stays $label", async ({ completedAt, submitted, caseStatus }) => {
        const { service, transaction, client } = setup({ completedAt, submitted, caseStatus });

        const updated = await service.recompute(caseId);

        expect(transaction.service_record_case.update).toHaveBeenCalledTimes(1);
        expect(updated.completedAt).toEqual(completedAt);
        expect(client.findFirst).not.toHaveBeenCalled();
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("updates the case without touching a client when it has no owner", async () => {
        const { service, transaction, client } = setup({ ownerId: null });

        const updated = await service.recompute(caseId);

        expect(transaction.service_record_case.update).toHaveBeenCalledTimes(1);
        expect(updated.completedAt).toEqual(new Date(now));
        expect(client.findUnique).not.toHaveBeenCalled();
        expect(client.findFirst).not.toHaveBeenCalled();
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("preserves a manually terminated client when the case completes", async () => {
        const { service, client } = setup({ serviceStatus: "terminated" });

        const updated = await service.recompute(caseId);

        expect(updated.completedAt).toEqual(new Date(now));
        expect(client.findFirst).toHaveBeenCalledTimes(1);
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("updates the case with a narrow client double that only has findUnique", async () => {
        const { service, transaction } = setup({ narrowClient: true });

        await expect(service.recompute(caseId)).resolves.toMatchObject({ completedAt: new Date(now) });

        expect(transaction.service_record_case.update).toHaveBeenCalledTimes(1);
        expect(transaction.service_record_case.findMany).toHaveBeenCalledTimes(1);
        expect(transaction.service_record_case.findMany).toHaveBeenCalledWith({ where: { branchId, clientId }, select: { id: true } });
    });

    it("updates the case without reconciling when client.updateMany is missing", async () => {
        const { service, transaction, client } = setup({ clientUpdateMany: false });

        await expect(service.recompute(caseId)).resolves.toMatchObject({ completedAt: new Date(now) });

        expect(transaction.service_record_case.update).toHaveBeenCalledTimes(1);
        expect(client.findFirst).not.toHaveBeenCalled();
    });

    it("updates the case without reconciling when service_record_case.findMany is missing", async () => {
        const { service, transaction, client } = setup({ caseFindMany: false });

        await expect(service.recompute(caseId)).resolves.toMatchObject({ completedAt: new Date(now) });

        expect(transaction.service_record_case.update).toHaveBeenCalledTimes(1);
        expect(client.findFirst).not.toHaveBeenCalled();
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("uses the lifecycle's captured clock for reconciliation when the case write crosses the client start date", async () => {
        const { service, client } = setup({
            completedAt: date("2026-12-04"),
            caseStatus: CASE_STATUS.READY_TO_FINALIZE,
            submitted: false,
            serviceStatus: "completed",
            clientStartDate: "2026-12-10",
            afterCaseUpdate: () => jest.setSystemTime(new Date("2026-12-12T03:00:00.000Z")),
        });

        await expect(service.recompute(caseId)).resolves.toMatchObject({ completedAt: null });

        expect(client.updateMany).toHaveBeenCalledTimes(1);
        expect(client.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: clientId, branchId, serviceStatus: "completed", deletedAt: null }),
            data: { serviceStatus: "waiting" },
        });
    });

    it("reconciles through a caller-owned transaction without opening a root transaction", async () => {
        const { service, prisma, client, tx } = setup();

        await service.recompute(caseId, tx);

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.client.findFirst).not.toHaveBeenCalled();
        expect(prisma.client.updateMany).not.toHaveBeenCalled();
        expect(client.updateMany).toHaveBeenCalledTimes(1);
        expect(client.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: clientId, branchId, serviceStatus: "active", deletedAt: null }),
            data: { serviceStatus: "completed" },
        });
    });

    it.each([CASE_STATUS.DOCUMENTS_CREATED, CASE_STATUS.TERMINATED_REVIEW_REQUIRED])(
        "does not update or reconcile a case whose fresh status is %s",
        async (caseStatus) => {
            const { service, transaction, client } = setup({ caseStatus });

            await expect(service.recompute(caseId)).resolves.toMatchObject({ status: caseStatus, completedAt: null });

            expect(transaction.service_record_case.update).not.toHaveBeenCalled();
            expect(client.findFirst).not.toHaveBeenCalled();
            expect(client.updateMany).not.toHaveBeenCalled();
        },
    );

    it.each([
        { owner: "root", callerOwned: false },
        { owner: "caller", callerOwned: true },
    ])("propagates a client write failure in a $owner-owned transaction", async ({ callerOwned }) => {
        const { service, client, tx } = setup();
        const error = new Error("client write failed");
        client.updateMany.mockRejectedValue(error);

        await expect(service.recompute(caseId, callerOwned ? tx : undefined)).rejects.toBe(error);
    });
});
