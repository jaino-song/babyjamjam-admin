import type { ServiceRecordContext } from "@babyjamjam/service-record-ui";
import { serviceRecordBabyLabel } from "@babyjamjam/shared/constants/service-record-display";
import type { AdminServiceRecordCaseSummary, ServiceRecordLinkCaseSummary } from "@babyjamjam/shared/types/service-record";

import type { Client } from "@/lib/client/types";

export function isConfirmedMultipleBirth(client?: Pick<Client, "fetalConfirmation" | "babyCount"> | null): boolean {
    const count = client?.babyCount ?? 0;
    return client?.fetalConfirmation === "CONFIRMED" && Number.isInteger(count) && count > 1;
}

export function verifiedServiceRecordBabyLabel(context: ServiceRecordContext | null): string | null {
    if (typeof context?.babyId !== "string" || !context.babyId.trim()) return null;
    return serviceRecordBabyLabel({
        rank: context.babyRank,
        babyCount: context.babyCount,
        babyName: context.header?.babyName,
    });
}

export function activeServiceRecordBabyLabel(
    record: AdminServiceRecordCaseSummary | undefined,
    babyName: unknown = record?.babyName,
): string | null {
    if (!record?.babyId || record.retired) return null;
    return serviceRecordBabyLabel({ rank: record.rank, babyCount: record.babyCount, babyName });
}

export function caregiverBundleBabyLabel({ rank, displayName }: ServiceRecordLinkCaseSummary): string {
    return serviceRecordBabyLabel({ rank, babyCount: Math.max(rank, 2), babyName: displayName }) ?? "아기";
}
