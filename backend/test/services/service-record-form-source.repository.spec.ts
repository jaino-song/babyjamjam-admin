import type { PrismaService } from "infrastructure/database/prisma.service";
import { ServiceRecordFormSourceRepository } from "infrastructure/database/repositories/service-record-form-source.repository";

describe("ServiceRecordFormSourceRepository", () => {
    const branchId = "b0000000-0000-4000-8000-000000000001";
    const caseId = "c0000000-0000-4000-8000-000000000001";
    const clientId = 1;
    const serviceDate = new Date("2026-07-09T00:00:00Z");
    const header = {
        momName: "김산모",
        momBirth: null,
        babyName: "이새봄",
        babyBirth: "2026-07-01",
        deliveryType: null,
        babyWeight: "3.15",
    };
    const assignments = [{
        id: "a0000000-0000-4000-8000-000000000001",
        scheduleId: 2,
        employeeId: 3,
        employeeNameSnapshot: "김제공",
        startDate: serviceDate,
        endDate: serviceDate,
    }];
    const days = [{
        id: "d0000000-0000-4000-8000-000000000001",
        scheduleId: 2,
        caseSessionIndex: 1,
        employeeId: 3,
        employeeNameSnapshot: "김제공",
        serviceDate,
        answers: { meals: 1 },
        etcService: null,
        notes: null,
        paymentConfirmed: false,
        clientSignature: null,
    }];
    const findFirst = jest.fn();
    const repository = new ServiceRecordFormSourceRepository({
        service_record_case: { findFirst },
    } as unknown as PrismaService);

    beforeEach(() => {
        findFirst.mockReset();
    });

    it("reads exactly the tenant-scoped form projection once and takes the provider from the branch", async () => {
        findFirst.mockResolvedValue({ ...header, branch: { name: "새봄점" }, assignments, days });

        expect(await repository.find(branchId, clientId, caseId)).toStrictEqual({
            header,
            providerName: "새봄점",
            assignments,
            days,
        });
        expect(findFirst).toHaveBeenCalledTimes(1);
        expect(findFirst.mock.calls[0]).toStrictEqual([{
            where: { id: caseId, branchId, clientId, client: { branchId, deletedAt: null } },
            select: {
                momName: true,
                momBirth: true,
                babyName: true,
                babyBirth: true,
                deliveryType: true,
                babyWeight: true,
                branch: { select: { name: true } },
                assignments: {
                    where: { branchId },
                    select: {
                        id: true,
                        scheduleId: true,
                        employeeId: true,
                        employeeNameSnapshot: true,
                        startDate: true,
                        endDate: true,
                    },
                    orderBy: [{ startDate: "asc" }, { id: "asc" }],
                },
                days: {
                    where: { branchId },
                    select: {
                        id: true,
                        scheduleId: true,
                        caseSessionIndex: true,
                        employeeId: true,
                        employeeNameSnapshot: true,
                        serviceDate: true,
                        answers: true,
                        etcService: true,
                        notes: true,
                        paymentConfirmed: true,
                        clientSignature: true,
                    },
                    orderBy: [{ caseSessionIndex: { sort: "asc", nulls: "last" } }, { id: "asc" }],
                },
            },
        }]);
    });

    it("returns null when the same scoped query finds no row", async () => {
        findFirst.mockResolvedValue(null);

        await expect(repository.find(branchId, clientId, caseId)).resolves.toBeNull();
        expect(findFirst).toHaveBeenCalledTimes(1);
    });
});
