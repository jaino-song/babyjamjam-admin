import type { ClientFormData, UpdateClientDto } from "@/features/clients/types";
import { serializeClientUpdateFields } from "./client-update-payload";

export function hasOtherClientTerminationEdits(baseline: ClientFormData, current: ClientFormData): boolean {
    const before = serializeClientUpdateFields(baseline);
    const after = serializeClientUpdateFields(current);
    const fields = Object.keys({ ...before, ...after }) as Array<keyof UpdateClientDto>;

    return fields.some((field) => field !== "serviceStatus" && after[field] !== before[field]);
}
