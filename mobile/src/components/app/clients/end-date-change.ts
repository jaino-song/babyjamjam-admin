import { serializeClientUpdateFields, type ClientUpdateFormFields } from "./client-update-payload";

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
