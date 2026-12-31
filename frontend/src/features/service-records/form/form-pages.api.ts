import { api } from "@/lib/api/client";

import { withServiceRecordCase } from "../utils/case-selection";

export class ServiceRecordFormChangedError extends Error {
    constructor() {
        super("Service record form changed during page load");
        this.name = "ServiceRecordFormChangedError";
    }
}

export async function fetchServiceRecordFormPages(
    clientId: string | number,
    caseId: string,
    signal: AbortSignal,
): Promise<Uint8Array[]> {
    const path = `/admin/service-records/client/${encodeURIComponent(String(clientId))}/form-pages`;
    const pages: Uint8Array[] = [];
    let snapshot: { count: number; stamp: string } | undefined;

    for (let page = 1; page <= (snapshot?.count ?? 1); page += 1) {
        const { data, headers } = await api.get<ArrayBuffer>(withServiceRecordCase(`${path}/${page}`, caseId), {
            responseType: "arraybuffer", signal,
        });
        const countHeader = headers["x-form-page-count"];
        const stamp = headers["x-form-stamp"];
        const count = Number(countHeader);
        if (typeof countHeader !== "string" || /[^0-9]/.test(countHeader) || !Number.isSafeInteger(count) || count < 1
            || typeof stamp !== "string" || stamp.length !== 32 || /[^0-9a-f]/i.test(stamp)) {
            throw new Error("Invalid service record form page headers");
        }
        if (snapshot && (stamp !== snapshot.stamp || count !== snapshot.count)) {
            throw new ServiceRecordFormChangedError();
        }
        snapshot ??= { count, stamp };
        pages.push(new Uint8Array(data));
    }

    return pages;
}
