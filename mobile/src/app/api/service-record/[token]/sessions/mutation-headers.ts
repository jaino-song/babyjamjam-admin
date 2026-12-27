import type { NextRequest } from "next/server";

import { SESSION_INSERTION_HEADER, sessionInsertionHeaders } from "@/lib/service-records/insertion-marker";

const ROW_VERSION_HEADER = "x-service-record-row-version";

export function serviceRecordMutationHeaders(request: NextRequest): Record<string, string> {
    const rowVersion = request.headers.get(ROW_VERSION_HEADER);
    return {
        ...sessionInsertionHeaders(request.headers.get(SESSION_INSERTION_HEADER)),
        ...(rowVersion === null ? {} : { [ROW_VERSION_HEADER]: rowVersion }),
    };
}
