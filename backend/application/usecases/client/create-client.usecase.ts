import { Inject, Injectable } from "@nestjs/common";
import { ClientEntity } from "domain/entities/client.entity";
import {
    ClientWithInitialSchedule,
    CLIENT_REPOSITORY,
    IClientRepository,
    InitialClientSchedule,
} from "domain/repositories/client.repository.interface";
import type { Prisma } from "@prisma/client";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { codeOnlyProblemException } from "application/utils/problem-bodies";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";
import { SERVICE_STATUS } from "domain/value-objects/service-status.vo";

type CreateClientParams = {
    name: string;
    address: string | null;
    phone: string | null;
    type: string | null;
    duration: number | null;
    allowBusinessDayMismatch?: boolean;
    fullPrice: string | null;
    grant: string | null;
    actualPrice: string | null;
    startDate: Date | null;
    endDate: Date | null;
    copaymentReceivedDate?: string | null;
    careCenter: boolean | null;
    voucherClient: boolean;
    birthday: string | null;
    dueDate: Date | null;
    birthDate: Date | null;
    serviceStatus: string | null;
    bookingConfirmedAt?: Date | null;
    breastPump: boolean;
    eDocId?: string | null;
    areaId?: string | null;
    smsAutomationEnabled?: boolean;
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
};

export function isTerminatedClientCreateRefusal(error: unknown): boolean {
    if (typeof error !== "object" || error === null
        || !("getResponse" in error) || typeof error.getResponse !== "function") {
        return false;
    }
    const response: unknown = error.getResponse();
    return typeof response === "object" && response !== null
        && "code" in response && response.code === "CLIENT_SERVICE_STATUS_INVALID"
        && "reason" in response && response.reason === "terminated_on_create";
}

@Injectable()
export class CreateClientUsecase {
    constructor(
        @Inject(CLIENT_REPOSITORY)
        private readonly clientRepository: IClientRepository,
        private readonly holidayCalendar: HolidayCalendarService,
    ) {}

    /**
     * SAVED computation: the derived duration is persisted, so the branch
     * calendar is read fresh. A caller that opens a transaction passes the
     * calendar it loaded BEFORE the transaction began (`calendar`); the read
     * here is only the fallback, and must not happen inside an open transaction
     * (it needs a second pooled connection).
     */
    async execute(
        branchid: string,
        params: CreateClientParams,
        transaction?: Prisma.TransactionClient,
        calendar?: KrBusinessDayCalendar,
        prelockedAuthorityOwnerIds?: readonly number[],
    ): Promise<ClientEntity> {
        this.assertInitialServiceStatus(params.serviceStatus);
        const branchCalendar = calendar ?? await this.holidayCalendar.forBranch(branchid, { fresh: true });
        const client = ClientEntity.create({
            ...params,
            eDocId: params.eDocId ?? null,
        }, branchCalendar);
        return this.clientRepository.create(branchid, client, transaction, prelockedAuthorityOwnerIds);
    }

    async executeWithInitialSchedule(
        branchid: string,
        params: CreateClientParams,
        schedule: InitialClientSchedule,
        transaction?: Prisma.TransactionClient,
        calendar?: KrBusinessDayCalendar,
        prelockedAuthorityOwnerIds?: readonly number[],
    ): Promise<ClientWithInitialSchedule> {
        this.assertInitialServiceStatus(params.serviceStatus);
        const branchCalendar = calendar ?? await this.holidayCalendar.forBranch(branchid, { fresh: true });
        const client = ClientEntity.create({
            ...params,
            eDocId: params.eDocId ?? null,
        }, branchCalendar);
        return this.clientRepository.createWithInitialSchedule(branchid, client, schedule, transaction, prelockedAuthorityOwnerIds);
    }

    private assertInitialServiceStatus(serviceStatus: CreateClientParams["serviceStatus"]): void {
        if (serviceStatus === SERVICE_STATUS.TERMINATED) {
            throw codeOnlyProblemException("CLIENT_SERVICE_STATUS_INVALID", { reason: "terminated_on_create" });
        }
    }
}
