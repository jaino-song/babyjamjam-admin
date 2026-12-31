import { serializeClientUpdateFields, type ClientUpdateFormFields } from "./client-update-payload";

export const TRIM_PRICING_CHANGE_MESSAGE =
    "종료일을 앞당겨 회차가 줄어드는 저장에서는 금액·바우처 정보를 함께 바꿀 수 없어요. 금액·바우처 변경을 먼저 저장한 뒤 종료일을 바꿔 주세요.";

export function hasTrimPricingChange(
    baseline: ClientUpdateFormFields,
    current: ClientUpdateFormFields,
    pricesManuallyEdited: boolean,
): boolean {
    if (baseline.voucherClient !== current.voucherClient || (baseline.type || null) !== (current.type || null)) return true;
    return pricesManuallyEdited && (["fullPrice", "grant", "actualPrice"] as const).some(
        (field) => (baseline[field] || null) !== (current[field] || null),
    );
}

export function isEndDateOnlyChange(baseline: ClientUpdateFormFields, current: ClientUpdateFormFields): boolean {
    const before = serializeClientUpdateFields(baseline);
    const after = serializeClientUpdateFields(current);

    return !!after.endDate
        && after.endDate !== before.endDate
        && after.startDate === before.startDate
        && after.duration === before.duration
        && after.allowSaturdayService === before.allowSaturdayService
        && after.allowSundayService === before.allowSundayService
        && after.allowHolidayService === before.allowHolidayService;
}
