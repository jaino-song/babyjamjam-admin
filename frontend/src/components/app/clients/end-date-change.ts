import type { ClientFormData } from "@/features/clients/types";
import { serializeClientUpdateFields } from "./client-update-payload";

export function isEndDateOnlyChange(baseline: ClientFormData, current: ClientFormData): boolean {
    const before = serializeClientUpdateFields(baseline);
    const after = serializeClientUpdateFields(current);
    return Boolean(after.endDate)
        && before.endDate !== after.endDate
        && before.startDate === after.startDate
        && before.duration === after.duration
        && before.allowSaturdayService === after.allowSaturdayService
        && before.allowSundayService === after.allowSundayService
        && before.allowHolidayService === after.allowHolidayService;
}
