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

type TrimPricingFields = Pick<ClientFormData, "voucherClient" | "type" | "fullPrice" | "grant" | "actualPrice">;

export function hasTrimPricingEdits(
    baseline: TrimPricingFields,
    current: TrimPricingFields,
    pricesManuallyEdited: boolean,
): boolean {
    return baseline.voucherClient !== current.voucherClient
        || (baseline.type || "") !== (current.type || "")
        || (pricesManuallyEdited && (
            (baseline.fullPrice || "") !== (current.fullPrice || "")
            || (baseline.grant || "") !== (current.grant || "")
            || (baseline.actualPrice || "") !== (current.actualPrice || "")
        ));
}
