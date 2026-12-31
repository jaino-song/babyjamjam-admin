import { authenticatedFetch } from "@/lib/api/authenticated-fetch";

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
    const path = `/api/admin/service-records/client/${encodeURIComponent(String(clientId))}/form-pages`;
    const query = `caseId=${encodeURIComponent(caseId)}`;
    const pages: Uint8Array[] = [];
    let snapshot: { count: number; stamp: string } | undefined;

    for (let page = 1; page <= (snapshot?.count ?? 1); page += 1) {
        const response = await authenticatedFetch(`${path}/${page}?${query}`, {
            cache: "no-store", credentials: "include", signal,
        });
        if (!response.ok) throw new Error("Failed to fetch service record form page");

        const countHeader = response.headers.get("x-form-page-count");
        const stamp = response.headers.get("x-form-stamp");
        const count = Number(countHeader);
        if (countHeader === null || /[^0-9]/.test(countHeader) || !Number.isSafeInteger(count) || count < 1
            || stamp === null || stamp.length !== 32 || /[^0-9a-f]/i.test(stamp)) {
            throw new Error("Invalid service record form page headers");
        }
        if (snapshot && (stamp !== snapshot.stamp || count !== snapshot.count)) {
            throw new ServiceRecordFormChangedError();
        }
        snapshot ??= { count, stamp };
        pages.push(new Uint8Array(await response.arrayBuffer()));
    }

    return pages;
}
