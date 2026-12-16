import type { ClientFormData, UpdateClientDto } from "@/features/clients/types";
import { serializeClientUpdateFields } from "./client-update-payload";

export function hasOtherClientTerminationEdits(baseline: ClientFormData, current: ClientFormData): boolean {
    const before = serializeClientUpdateFields(baseline);
    const after = serializeClientUpdateFields(current);

    return (Object.keys(after) as Array<keyof UpdateClientDto>).some((field) =>
        field !== "serviceStatus" && after[field] !== undefined && after[field] !== before[field],
    );
}
