import { Injectable } from "@nestjs/common";
import type {
    ServiceRecordFormSource,
    ServiceRecordFormSourceRepository as ServiceRecordFormSourcePort,
} from "domain/repositories/service-record-form-source.repository.interface";
import { PrismaService } from "infrastructure/database/prisma.service";

@Injectable()
export class ServiceRecordFormSourceRepository implements ServiceRecordFormSourcePort {
    constructor(private readonly prisma: PrismaService) {}

    async find(branchId: string, clientId: number, caseId: string): Promise<ServiceRecordFormSource | null> {
        const row = await this.prisma.service_record_case.findFirst({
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
        });
        if (!row) return null;

        const { branch, assignments, days, ...header } = row;
        return { header, providerName: branch.name, assignments, days };
    }
}
