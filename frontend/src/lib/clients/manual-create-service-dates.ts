import type { ClientFormData } from "@/features/clients/types";

export function getMissingManualCreateServiceDate({
    serviceStatus,
    startDate,
    endDate,
}: Pick<ClientFormData, "serviceStatus" | "startDate" | "endDate">): "startDate" | "endDate" | null {
    if (serviceStatus !== "waiting" && serviceStatus !== "active" && serviceStatus !== "completed") return null;
    if (!startDate) return "startDate";
    return endDate ? null : "endDate";
}
