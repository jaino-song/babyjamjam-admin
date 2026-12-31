import type { ClientAllocationWrite, LegacyRecordBinding, ServiceStatus, UpdateClientDto } from "@/lib/client/types";

/**
 * What the mobile client edit forms send to `PATCH /clients/:id`.
 *
 * Mirror of the desktop `frontend/src/components/app/clients/client-update-payload.ts`; the parity
 * test next to this file keeps the two in step. Both mobile edit surfaces (the clients wizard page
 * and the client form dialog) share this one helper.
 *
 * A form is opened on a snapshot of the client, but the backend moves a client's end date on its
 * own while the form is open (a delayed session extends it). Sending every field would write the
 * snapshot's end date back and silently undo that extension. So an edit sends only what the user
 * actually changed, and any save that touches the service period carries the end date the form was
 * opened with as `expectedEndDate`, which the backend turns into a 409 instead of an overwrite.
 */

/** What the backend answers when `expectedEndDate` no longer matches the stored end date. */
export const CLIENT_END_DATE_CHANGED_MESSAGE =
    "그동안 서비스 종료일이 바뀌어 저장하지 않았어요. 창을 닫고 다시 열어 최신 정보로 수정해 주세요.";

export const CLIENT_END_DATE_WITH_CAREGIVER_MESSAGE =
    "종료일 변경과 제공인력 변경은 따로 저장해 주세요.";

export const END_DATE_CHANGED_PROBLEM_CODE = "SERVICE_RECORD_WRITE_TARGET_CHANGED";

/**
 * The fields either mobile edit form holds. `birthDate` and `areaId` are absent from the dialog,
 * and an absent field is never sent.
 */
export interface ClientUpdateFormFields {
    name: string;
    birthday?: string | null;
    dueDate?: string | null;
    birthDate?: string | null;
    address?: string | null;
    phone?: string | null;
    primaryEmployeeId: number | null;
    secondaryEmployeeId?: number | null;
    type?: string | null;
    duration?: number | null;
    fullPrice?: string | null;
    grant?: string | null;
    actualPrice?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    copaymentReceivedDate?: string | null;
    careCenter: boolean;
    voucherClient: boolean;
    breastPump: boolean;
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
    serviceStatus?: ServiceStatus | null;
    areaId?: string | null;
}

/** Fields that together describe the service period and that the backend validates as one unit. */
const SERVICE_PERIOD_FIELDS = ["startDate", "endDate", "duration"] as const;

/**
 * The full update body for a form state: every field the form owns, normalized exactly as it is
 * sent. The primary employee is left out when unset (the backend does not accept a null one). The
 * secondary employee keeps an explicit `null`: that is how a client's second provider is removed, and
 * the backend tells `null` (remove) from `undefined` (leave alone). An unchanged `null` still compares
 * equal to the baseline's, so it is not sent.
 */
export function serializeClientUpdateFields(form: ClientUpdateFormFields): UpdateClientDto {
    return {
        name: form.name,
        birthday: form.birthday,
        dueDate: (form.dueDate ?? "") || null,
        ...(form.birthDate !== undefined && { birthDate: form.birthDate || null }),
        address: form.address,
        phone: form.phone,
        ...(form.primaryEmployeeId !== null && { primaryEmployeeId: form.primaryEmployeeId }),
        ...(form.secondaryEmployeeId !== undefined && { secondaryEmployeeId: form.secondaryEmployeeId }),
        type: form.voucherClient ? form.type : null,
        duration: form.duration || null,
        fullPrice: form.fullPrice || null,
        grant: form.voucherClient ? form.grant || null : "0",
        actualPrice: form.voucherClient ? form.actualPrice || null : form.fullPrice || null,
        startDate: (form.startDate ?? "") || null,
        endDate: (form.endDate ?? "") || null,
        copaymentReceivedDate: form.copaymentReceivedDate || null,
        careCenter: form.careCenter,
        voucherClient: form.voucherClient,
        breastPump: form.breastPump,
        // Optional on the form: a form that does not own the toggles (or a legacy client without
        // them) sends nothing, and an unchanged value is dropped by the diff in buildClientUpdatePayload.
        ...(form.allowSaturdayService !== undefined && { allowSaturdayService: form.allowSaturdayService }),
        ...(form.allowSundayService !== undefined && { allowSundayService: form.allowSundayService }),
        ...(form.allowHolidayService !== undefined && { allowHolidayService: form.allowHolidayService }),
        serviceStatus: form.serviceStatus,
        ...(form.areaId !== undefined && { areaId: form.areaId || null }),
    };
}

/** Whether saving `current` over `baseline` would write any service period field. */
export function hasServicePeriodChange(
    baseline: ClientUpdateFormFields,
    current: ClientUpdateFormFields,
): boolean {
    const baselineFields = serializeClientUpdateFields(baseline);
    const currentFields = serializeClientUpdateFields(current);
    return SERVICE_PERIOD_FIELDS.some((key) => currentFields[key] !== baselineFields[key]);
}

export interface BuildClientUpdatePayloadInput {
    /** Form state when the form was opened on the client. */
    baseline: ClientUpdateFormFields;
    /** Form state being saved. */
    current: ClientUpdateFormFields;
    /** Set after the user confirmed a service period whose length differs from its business days. */
    allowBusinessDayMismatch?: boolean;
    allocation?: ClientAllocationWrite & { expectedAllocationVersion: string; legacyRecordBinding?: LegacyRecordBinding };
}

export function buildClientUpdatePayload({
    baseline,
    current,
    allowBusinessDayMismatch,
    allocation,
}: BuildClientUpdatePayloadInput): UpdateClientDto {
    const baselineFields = serializeClientUpdateFields(baseline);
    const currentFields = serializeClientUpdateFields(current);

    const payload: Record<string, unknown> = {};
    for (const key of Object.keys(currentFields) as Array<keyof UpdateClientDto>) {
        if (allocation && (key === "primaryEmployeeId" || key === "secondaryEmployeeId")) continue;
        const value = currentFields[key];
        if (value === undefined || value === baselineFields[key]) continue;
        payload[key] = value;
    }

    // The backend checks the supplied duration against the merged dates, so a period edit is sent
    // as the whole period rather than as whichever half happened to change.
    if (SERVICE_PERIOD_FIELDS.some((key) => key in payload)) {
        for (const key of SERVICE_PERIOD_FIELDS) payload[key] = currentFields[key];
        payload.expectedEndDate = baselineFields.endDate ?? null;
        if (allowBusinessDayMismatch) payload.allowBusinessDayMismatch = true;
    }

    if (!allocation) return payload as UpdateClientDto;

    // The backend rejects either legacy key even with a null value. Copy only allocation fields.
    const {
        fetalType, babyCount, providers, voucherIssuanceYear, babyAssignments, expectedAllocationVersion, legacyRecordBinding,
    } = allocation;
    return {
        ...payload, fetalType, babyCount, providers, voucherIssuanceYear, babyAssignments, expectedAllocationVersion,
        ...(legacyRecordBinding ? { legacyRecordBinding } : {}),
    };
}

/** Splits a remembered start-date-change body: the backend refuses a start change and a caregiver change in one request. */
export function splitEmployeeChangeFromStartDateChange(dto: UpdateClientDto): {
    startDateDto: UpdateClientDto;
    employeeDto: UpdateClientDto | null;
} {
    if (dto.providers !== undefined) return { startDateDto: dto, employeeDto: null };

    const startDateDto = { ...dto };
    delete startDateDto.primaryEmployeeId;
    delete startDateDto.secondaryEmployeeId;

    const employeeDto: UpdateClientDto = {};
    const hasPrimary = Object.prototype.hasOwnProperty.call(dto, "primaryEmployeeId");
    const hasSecondary = Object.prototype.hasOwnProperty.call(dto, "secondaryEmployeeId");
    if (hasPrimary) employeeDto.primaryEmployeeId = dto.primaryEmployeeId;
    if (hasSecondary) employeeDto.secondaryEmployeeId = dto.secondaryEmployeeId;

    return { startDateDto, employeeDto: hasPrimary || hasSecondary ? employeeDto : null };
}
