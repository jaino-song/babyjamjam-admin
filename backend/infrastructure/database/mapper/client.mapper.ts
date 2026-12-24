import { ClientEntity } from "domain/entities/client.entity";

type ClientRow = {
    id: number;
    name: string;
    address: string | null;
    phone: string | null;
    type: string | null;
    duration: number | null;
    fullPrice: string | null;
    grant: string | null;
    actualPrice: string | null;
    originalDuration?: number | null;
    originalFullPrice?: string | null;
    originalGrant?: string | null;
    originalActualPrice?: string | null;
    copaymentReceivedDate?: Date | null;
    startDate: Date | null;
    endDate: Date | null;
    careCenter: boolean | null;
    voucherClient: boolean;
    birthday: string | null;
    dueDate?: Date | null;
    birthDate?: Date | null;
    createdAt?: Date | null;
    serviceStatus: string | null;
    bookingConfirmedAt: Date | null;
    breastPump: boolean;
    eDocId: string | null;
    areaId?: string | null;
    branchId?: string | null;
    suppressGreetingSms?: boolean;
    smsAutomationEnabled?: boolean;
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
    phoneNormalized?: string | null;
};

export class ClientMapper {
    static toDomain(row: ClientRow): ClientEntity {
        return ClientEntity.reconstitute(
            row.id,
            row.name,
            row.address,
            row.phone,
            row.type,
            row.duration,
            row.fullPrice,
            row.grant,
            row.actualPrice,
            row.startDate,
            row.endDate,
            row.careCenter,
            row.voucherClient,
            row.birthday,
            row.dueDate ?? null,
            row.serviceStatus,
            row.breastPump,
            row.eDocId,
            row.createdAt ?? null,
            row.areaId ?? null,
            row.branchId ?? null,
            row.suppressGreetingSms ?? false,
            row.birthDate ?? null,
            row.phoneNormalized,
            row.bookingConfirmedAt,
            row.smsAutomationEnabled ?? true,
            row.allowSaturdayService ?? false,
            row.allowSundayService ?? false,
            row.allowHolidayService ?? false,
            row.copaymentReceivedDate?.toISOString().slice(0, 10) ?? null,
            row.originalDuration,
            row.originalFullPrice,
            row.originalGrant,
            row.originalActualPrice,
        );
    }

    static toPrismaCreate(entity: ClientEntity) {
        return {
            name: entity.name,
            address: entity.address,
            phone: entity.phone,
            phoneNormalized: entity.phoneNormalized,
            type: entity.type,
            duration: entity.duration,
            fullPrice: entity.fullPrice,
            grant: entity.grant,
            actualPrice: entity.actualPrice,
            startDate: entity.startDate,
            endDate: entity.endDate,
            copaymentReceivedDate: entity.copaymentReceivedDate === null
                ? null
                : new Date(`${entity.copaymentReceivedDate}T00:00:00Z`),
            careCenter: entity.careCenter,
            voucherClient: entity.voucherClient,
            birthday: entity.birthday,
            dueDate: entity.dueDate,
            birthDate: entity.birthDate,
            createdAt: entity.createdAt ?? undefined,
            bookingConfirmedAt: entity.bookingConfirmedAt,
            serviceStatus: entity.serviceStatus,
            breastPump: entity.breastPump,
            eDocId: entity.eDocId,
            areaId: entity.areaId,
            suppressGreetingSms: entity.suppressGreetingSms,
            smsAutomationEnabled: entity.smsAutomationEnabled,
            allowSaturdayService: entity.allowSaturdayService,
            allowSundayService: entity.allowSundayService,
            allowHolidayService: entity.allowHolidayService,
        };
    }

    static toPrismaUpdate(entity: ClientEntity) {
        return {
            name: entity.name,
            address: entity.address,
            phone: entity.phone,
            phoneNormalized: entity.phoneNormalized,
            type: entity.type,
            duration: entity.duration,
            fullPrice: entity.fullPrice,
            grant: entity.grant,
            actualPrice: entity.actualPrice,
            startDate: entity.startDate,
            endDate: entity.endDate,
            careCenter: entity.careCenter,
            voucherClient: entity.voucherClient,
            birthday: entity.birthday,
            dueDate: entity.dueDate,
            birthDate: entity.birthDate,
            serviceStatus: entity.serviceStatus,
            breastPump: entity.breastPump,
            eDocId: entity.eDocId,
            areaId: entity.areaId,
            suppressGreetingSms: entity.suppressGreetingSms,
            allowSaturdayService: entity.allowSaturdayService,
            allowSundayService: entity.allowSundayService,
            allowHolidayService: entity.allowHolidayService,
        };
    }
}
