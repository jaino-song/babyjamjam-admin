import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { clientCodeOnlyProblemBody, clientProblemBody } from "application/usecases/client/client-write-validation";
import { ClientEntity } from "domain/entities/client.entity";
import { ClientSessionCutFieldsLockedError } from "domain/errors/client-session-cut-fields-locked.error";
import { CLIENT_REPOSITORY, IClientRepository } from "domain/repositories/client.repository.interface";
import type { Prisma } from "@prisma/client";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";

export type UpdateClientParams = {
    name?: string;
    address?: string | null;
    phone?: string | null;
    type?: string | null;
    duration?: number | null;
    fullPrice?: string | null;
    grant?: string | null;
    actualPrice?: string | null;
    startDate?: Date | null;
    endDate?: Date | null;
    careCenter?: boolean | null;
    voucherClient?: boolean;
    birthday?: string | null;
    dueDate?: Date | null;
    birthDate?: Date | null;
    serviceStatus?: string | null;
    breastPump?: boolean;
    eDocId?: string | null;
    areaId?: string | null;
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
};

export class ClientTargetVersionMismatchError extends Error {
    constructor() {
        super("Client changed after approval; review a new proposal");
        this.name = "ClientTargetVersionMismatchError";
    }
}

@Injectable()
export class UpdateClientUsecase {
    constructor(
        @Inject(CLIENT_REPOSITORY)
        private readonly clientRepository: IClientRepository,
        private readonly holidayCalendar: HolidayCalendarService,
    ) {}

    async execute(
        branchid: string,
        id: number,
        updates: UpdateClientParams,
        transaction?: Prisma.TransactionClient,
        calendar?: KrBusinessDayCalendar,
    ): Promise<ClientEntity> {
        assertNonNullableClientPatch(updates);
        // SAVED computation: update() re-derives the persisted duration. A
        // caller with an open transaction passes the calendar it loaded before
        // opening it; the in-transaction read is only the fallback.
        const branchCalendar = calendar ?? await this.holidayCalendar.forBranch(branchid, { fresh: true });
        const client = transaction
            ? await this.clientRepository.findByIdForUpdate(branchid, id, transaction)
            : await this.clientRepository.findById(branchid, id);
        if (!client) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }

        try {
            client.update(updates, branchCalendar);
        } catch (error) {
            rethrowClientUpdateError(error);
        }
        return this.clientRepository.update(branchid, client, transaction);
    }

    /**
     * Approval-bound update. The repository acquires the client row lock,
     * compares the exact target hash and mutates before releasing the lock.
     * This method intentionally has no unlocked fallback.
     */
    async executeApprovedTarget(
        branchid: string,
        id: number,
        updates: UpdateClientParams,
        expectedTargetVersion: string,
        transaction?: Prisma.TransactionClient,
        calendar?: KrBusinessDayCalendar,
    ): Promise<ClientEntity> {
        assertNonNullableClientPatch(updates);
        // SAVED computation: loaded before the repository takes the row lock
        // (and, for a transactional caller, before the transaction opened).
        const branchCalendar = calendar ?? await this.holidayCalendar.forBranch(branchid, { fresh: true });
        const updated = await this.clientRepository.updateIfTargetVersion(
            branchid,
            id,
            expectedTargetVersion,
            updates,
            branchCalendar,
            transaction,
        ).catch(rethrowClientUpdateError);
        if (updated) return updated;
        // A null result is intentionally treated as an approval conflict. The
        // repository performed the existence check and target comparison while
        // holding the row lock; do not add an unlocked read or update fallback.
        throw new ClientTargetVersionMismatchError();
    }
}

function rethrowClientUpdateError(error: unknown): never {
    if (error instanceof ClientSessionCutFieldsLockedError) {
        throw new ConflictException(clientCodeOnlyProblemBody(
            "CLIENT_SESSION_CUT_FIELDS_LOCKED", PROBLEM_CATALOG.CLIENT_SESSION_CUT_FIELDS_LOCKED.detail["ko-KR"],
        ));
    }
    throw error;
}

function assertNonNullableClientPatch(updates: UpdateClientParams): void {
    for (const field of [
        "name",
        "voucherClient",
        "breastPump",
        "allowSaturdayService",
        "allowSundayService",
        "allowHolidayService",
    ] as const) {
        if (Object.prototype.hasOwnProperty.call(updates, field) && updates[field] === null) {
            throw new BadRequestException(clientProblemBody("VALIDATION_FAILED", {
                pointer: `/${field}`,
                code: "REQUIRED",
                detail: `${field} 항목은 비울 수 없습니다.`,
                location: "body",
            }));
        }
    }
}
