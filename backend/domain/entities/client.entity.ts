import {
    computeServiceStatus,
    isAutomaticServiceStatusTransitionAllowed,
    ServiceStatusType,
} from "domain/value-objects/service-status.vo";
import { assertValidPhone, normalizePhone } from "domain/utils/normalize-phone";
import { normalizeKoreanWon } from "domain/value-objects/money.vo";
import { ClientSessionCutFieldsLockedError } from "domain/errors/client-session-cut-fields-locked.error";
import { normalizeClientPricing } from "domain/services/client-pricing";
import { changedSessionCutFields } from "domain/services/client-session-cut";
import type { KrBusinessDayCalendar, ServiceDayPolicy } from "domain/utils/business-days";

interface UpdateClientProps {
    name?: string;
    address?: string | null;
    phone?: string | null;
    type?: string | null;
    duration?: number | null;
    allowBusinessDayMismatch?: boolean;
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
}

interface CreateClientProps {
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
    /** Set only when the creator confirmed the booking at creation. */
    bookingConfirmedAt?: Date | null;
    breastPump: boolean;
    eDocId: string | null;
    areaId?: string | null;
    createdAt?: Date | null;
    suppressGreetingSms?: boolean;
    smsAutomationEnabled?: boolean;
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
}

type ServiceDayFlags = {
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
};

/**
 * The per-client service-day policy carried by a client row, entity, or
 * request patch. A missing flag means "not allowed", the weekday-only default.
 */
export function serviceDayPolicyOf(c: ServiceDayFlags): ServiceDayPolicy {
    return {
        saturday: c.allowSaturdayService === true,
        sunday: c.allowSundayService === true,
        holiday: c.allowHolidayService === true,
    };
}

/** The policy after applying a patch: a flag the patch supplies wins, the others keep their current value. */
export function mergeServiceDayPolicy(current: ServiceDayFlags, patch: ServiceDayFlags): ServiceDayPolicy {
    return serviceDayPolicyOf({
        allowSaturdayService: patch.allowSaturdayService ?? current.allowSaturdayService,
        allowSundayService: patch.allowSundayService ?? current.allowSundayService,
        allowHolidayService: patch.allowHolidayService ?? current.allowHolidayService,
    });
}

/**
 * The single wording for "the submitted 서비스 기간 does not fit the service
 * period". Four call sites across the domain, application, and agent layers
 * raise it and their tests assert it verbatim, so it lives in one place.
 */
export function clientDurationOutOfRangeMessage(derivedDuration: number): string {
    return `서비스 기간은 1일 이상 ${derivedDuration}일 이하여야 합니다. (시작일~종료일 영업일 기준)`;
}

/** Raised in the domain, the service, and the agent provider alike. */
export const CLIENT_DURATION_NEEDS_SERVICE_PERIOD_MESSAGE =
    "서비스 기간을 지정하려면 시작일과 종료일이 모두 있어야 합니다.";

function deriveCreatedClientDuration(
    startDate: Date | null,
    endDate: Date | null,
    suppliedDuration: number | null | undefined,
    allowBusinessDayMismatch: boolean | undefined,
    calendar: KrBusinessDayCalendar,
): number | null {
    if (!startDate || !endDate) {
        // A pre-booking may carry an explicit policy duration before both
        // calendar endpoints are known. There is no date-derived value to
        // contradict it yet; once the range is completed, the branch below
        // derives and verifies the canonical count.
        return suppliedDuration ?? null;
    }

    if (
        Number.isNaN(startDate.getTime())
        || Number.isNaN(endDate.getTime())
        || startDate.getTime() > endDate.getTime()
    ) {
        throw new Error("서비스 시작일은 종료일보다 늦을 수 없습니다.");
    }

    const derivedDuration = calendar.countBusinessDays(
        startDate.toISOString().slice(0, 10),
        endDate.toISOString().slice(0, 10),
    );
    if (derivedDuration === null) {
        throw new Error("서비스 기간을 계산할 수 없습니다.");
    }
    // duration is the contracted session count and is authoritative once
    // set; the derived business-day count only needs to be large enough to
    // contain it (a postponed session extends the end date while the count
    // stays fixed), so a supplied duration is rejected only when it cannot
    // fit (null, non-integer, or exceeding the derived count). A supplied
    // value that fits is otherwise kept as-is; an omitted one falls back to
    // the derived count. An explicit confirmation permits weekend/holiday
    // sessions without changing the supplied duration or either date.
    if (
        suppliedDuration !== undefined
        && (
            suppliedDuration === null
            || !Number.isSafeInteger(suppliedDuration)
            || suppliedDuration < 1
            || (suppliedDuration > derivedDuration && allowBusinessDayMismatch !== true)
        )
    ) {
        throw new Error(clientDurationOutOfRangeMessage(derivedDuration));
    }
    return suppliedDuration ?? derivedDuration;
}

export class ClientEntity {
    constructor(
        public readonly id: number,
        public name: string,
        public address: string | null,
        public phone: string | null,
        public type: string | null,
        public duration: number | null,
        public fullPrice: string | null,
        public grant: string | null,
        public actualPrice: string | null,
        public startDate: Date | null,
        public endDate: Date | null,
        public careCenter: boolean | null,
        public voucherClient: boolean,
        public birthday: string | null,
        public serviceStatus: string | null,
        public breastPump: boolean,
        public eDocId: string | null,
        public dueDate: Date | null = null,
        public createdAt: Date | null = null,
        public areaId: string | null = null,
        // Owning tenant; populated by ClientMapper on reads so downstream
        // consumers (e.g. message log rows) can scope records to the branch.
        public branchId: string | null = null,
        public suppressGreetingSms: boolean = false,
        public birthDate: Date | null = null,
        /** Canonical identity key; display formatting remains in `phone`. */
        public phoneNormalized: string | null = normalizePhone(phone),
        public readonly bookingConfirmedAt: Date | null = null,
        /**
         * Per-client switch for automatic SMS. Written by the create and the
         * dedicated update path only; the entity-wide persistence update
         * deliberately leaves the column alone.
         */
        public smsAutomationEnabled: boolean = true,
        /** Per-client service-day policy: may service run on Saturdays / Sundays / public holidays. */
        public allowSaturdayService: boolean = false,
        public allowSundayService: boolean = false,
        public allowHolidayService: boolean = false,
        public readonly copaymentReceivedDate: string | null = null,
        public readonly originalDuration: number | null = null,
        public readonly originalFullPrice: string | null = null,
        public readonly originalGrant: string | null = null,
        public readonly originalActualPrice: string | null = null,
    ) {}

    isGoingToCareCenter(): boolean {
        return this.careCenter === true;
    }

    isVoucherClient(): boolean {
        return this.voucherClient;
    }

    /**
     * Compute the current service status based on dates
     * Returns the computed status without modifying the entity
     */
    computeCurrentStatus(): ServiceStatusType {
        return computeServiceStatus(this.serviceStatus, this.startDate, this.endDate, this.bookingConfirmedAt);
    }

    /**
     * Check if the stored status differs from the computed status
     * If true, the status should be updated in the database
     */
    needsStatusUpdate(): boolean {
        const computed = this.computeCurrentStatus();
        return isAutomaticServiceStatusTransitionAllowed(this.serviceStatus, computed);
    }

    static create(
        props: CreateClientProps,
        calendar: KrBusinessDayCalendar,
    ): ClientEntity {
        const phoneNormalized = assertValidPhone(props.phone);
        const duration = deriveCreatedClientDuration(
            props.startDate,
            props.endDate,
            props.duration,
            props.allowBusinessDayMismatch,
            calendar.withServiceDays(serviceDayPolicyOf(props)),
        );
        return new ClientEntity(
            0,
            props.name,
            props.address,
            props.phone,
            props.type,
            duration,
            normalizeKoreanWon(props.fullPrice),
            normalizeKoreanWon(props.grant),
            normalizeKoreanWon(props.actualPrice),
            props.startDate,
            props.endDate,
            props.careCenter,
            props.voucherClient,
            props.birthday,
            computeServiceStatus(props.serviceStatus, props.startDate, props.endDate, props.bookingConfirmedAt ?? null),
            props.breastPump,
            props.eDocId,
            props.dueDate,
            props.createdAt ?? new Date(),
            props.areaId ?? null,
            null,
            props.suppressGreetingSms ?? false,
            props.birthDate,
            phoneNormalized,
            props.bookingConfirmedAt ?? null,
            props.smsAutomationEnabled ?? true,
            props.allowSaturdayService ?? false,
            props.allowSundayService ?? false,
            props.allowHolidayService ?? false,
            props.copaymentReceivedDate ?? null,
        );
    }

    update(props: UpdateClientProps, calendar: KrBusinessDayCalendar): void {
        // Optional means omitted/preserve; null is an explicit clear for a
        // nullable column. Checking against undefined keeps those states
        // distinct without spreading a partial patch over persisted values.
        const hasServiceDateUpdate = props.startDate !== undefined || props.endDate !== undefined;
        const nextStartDate = props.startDate === undefined ? this.startDate : props.startDate;
        const nextEndDate = props.endDate === undefined ? this.endDate : props.endDate;
        let derivedDuration: number | null | undefined;

        // Validate and derive the complete service-period patch before
        // mutating any field. This keeps an invalid date/duration proposal from
        // partially changing the in-memory aggregate.
        if (nextStartDate && nextEndDate) {
            // duration is the contracted session count and authoritative
            // once set. A supplied value must fit within the Korean
            // business-day count for the (possibly patched) period —
            // deriveCreatedClientDuration validates that and returns it
            // unchanged; an omitted value returns the raw derived count,
            // used below only to fill a still-null duration.
            derivedDuration = deriveCreatedClientDuration(
                nextStartDate,
                nextEndDate,
                props.duration,
                props.allowBusinessDayMismatch,
                calendar.withServiceDays(mergeServiceDayPolicy(this, props)),
            );
        } else if (hasServiceDateUpdate) {
            // An explicit non-null duration requires a complete service
            // period. An omitted duration is left as-is: it no longer
            // depends on a complete range (a pre-booking may carry one),
            // so clearing a date must not silently wipe out a stored count.
            if (props.duration !== undefined && props.duration !== null) {
                throw new Error(CLIENT_DURATION_NEEDS_SERVICE_PERIOD_MESSAGE);
            }
        }

        if (this.originalDuration !== null) {
            const next = {
                duration: props.duration !== undefined ? props.duration : this.duration ?? derivedDuration ?? null,
                voucherClient: props.voucherClient ?? this.voucherClient,
                type: props.type !== undefined ? props.type : this.type,
                fullPrice: props.fullPrice !== undefined ? props.fullPrice : this.fullPrice,
                grant: props.grant !== undefined ? props.grant : this.grant,
                actualPrice: props.actualPrice !== undefined ? props.actualPrice : this.actualPrice,
            };
            if (changedSessionCutFields(this, next).length > 0) throw new ClientSessionCutFieldsLockedError();

            // Persist the non-voucher values that the comparison used even
            // when a caller supplied a patch without AI-chat normalization.
            if (!next.voucherClient && (props.type !== undefined || props.grant !== undefined || props.actualPrice !== undefined)) {
                const pricing = normalizeClientPricing(next);
                props = {
                    ...props,
                    type: props.type === undefined ? undefined : pricing.type,
                    grant: props.grant === undefined ? undefined : pricing.grant,
                    actualPrice: props.actualPrice === undefined ? undefined : pricing.actualPrice,
                };
            }
        }

        if (props.name !== undefined) this.name = props.name;
        if (props.address !== undefined) this.address = props.address;
        if (props.phone !== undefined) {
            const phoneNormalized = assertValidPhone(props.phone);
            this.phone = props.phone;
            this.phoneNormalized = phoneNormalized;
        }
        if (props.type !== undefined) this.type = props.type;
        // A supplied duration always wins. An omitted one is left
        // untouched, except to fill a still-null duration once the
        // service period is complete, so a client created without dates
        // still ends up with a persisted count.
        if (props.duration !== undefined) {
            this.duration = props.duration;
        } else if (nextStartDate && nextEndDate && this.duration === null) {
            this.duration = derivedDuration!;
        }
        if (props.fullPrice !== undefined) this.fullPrice = normalizeKoreanWon(props.fullPrice);
        if (props.grant !== undefined) this.grant = normalizeKoreanWon(props.grant);
        if (props.actualPrice !== undefined) this.actualPrice = normalizeKoreanWon(props.actualPrice);
        if (props.startDate !== undefined) this.startDate = props.startDate;
        if (props.endDate !== undefined) this.endDate = props.endDate;
        if (props.careCenter !== undefined) this.careCenter = props.careCenter;
        if (props.voucherClient !== undefined) this.voucherClient = props.voucherClient;
        if (props.birthday !== undefined) this.birthday = props.birthday;
        if (props.dueDate !== undefined) this.dueDate = props.dueDate;
        if (props.birthDate !== undefined) this.birthDate = props.birthDate;
        if (props.serviceStatus !== undefined) this.serviceStatus = props.serviceStatus;
        if (props.breastPump !== undefined) this.breastPump = props.breastPump;
        if (props.eDocId !== undefined) this.eDocId = props.eDocId;
        if (props.areaId !== undefined) this.areaId = props.areaId;
        if (props.allowSaturdayService !== undefined) this.allowSaturdayService = props.allowSaturdayService;
        if (props.allowSundayService !== undefined) this.allowSundayService = props.allowSundayService;
        if (props.allowHolidayService !== undefined) this.allowHolidayService = props.allowHolidayService;
    }

    /**
     * Reconstitute an entity from persistence data (used by Mapper).
     * This method is infrastructure-agnostic - it only knows domain types.
     */
    static reconstitute(
        id: number,
        name: string,
        address: string | null,
        phone: string | null,
        type: string | null,
        duration: number | null,
        fullPrice: string | null,
        grant: string | null,
        actualPrice: string | null,
        startDate: Date | null,
        endDate: Date | null,
        careCenter: boolean | null,
        voucherClient: boolean,
        birthday: string | null,
        dueDate: Date | null,
        serviceStatus: string | null,
        breastPump: boolean,
        eDocId: string | null,
        createdAt: Date | null = null,
        areaId: string | null = null,
        branchId: string | null = null,
        suppressGreetingSms: boolean = false,
        birthDate: Date | null = null,
        phoneNormalized?: string | null,
        bookingConfirmedAt: Date | null = null,
        smsAutomationEnabled: boolean = true,
        allowSaturdayService: boolean = false,
        allowSundayService: boolean = false,
        allowHolidayService: boolean = false,
        copaymentReceivedDate: string | null = null,
        originalDuration: number | null = null,
        originalFullPrice: string | null = null,
        originalGrant: string | null = null,
        originalActualPrice: string | null = null,
    ): ClientEntity {
        return new ClientEntity(
            id,
            name,
            address,
            phone,
            type,
            duration,
            // Normalize legacy rows on read so a previously formatted value
            // remains usable while all subsequent writes use the canonical
            // ungrouped representation. Legacy blank fields mean an amount
            // was not entered; preserve that absence instead of inventing zero.
            normalizeKoreanWon(fullPrice?.trim() || null),
            normalizeKoreanWon(grant?.trim() || null),
            normalizeKoreanWon(actualPrice?.trim() || null),
            startDate,
            endDate,
            careCenter,
            voucherClient,
            birthday,
            serviceStatus,
            breastPump,
            eDocId,
            dueDate,
            createdAt,
            areaId,
            branchId,
            suppressGreetingSms,
            birthDate,
            phoneNormalized,
            bookingConfirmedAt,
            smsAutomationEnabled,
            allowSaturdayService,
            allowSundayService,
            allowHolidayService,
            copaymentReceivedDate,
            originalDuration,
            normalizeKoreanWon(originalFullPrice?.trim() || null),
            normalizeKoreanWon(originalGrant?.trim() || null),
            normalizeKoreanWon(originalActualPrice?.trim() || null),
        );
    }
}
