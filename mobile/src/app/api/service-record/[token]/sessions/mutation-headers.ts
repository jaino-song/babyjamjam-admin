import type { NextRequest } from "next/server";

import { getServiceRecordAuthorization } from "@/lib/api/service-record-auth";
import { SESSION_INSERTION_HEADER, sessionInsertionHeaders } from "@/lib/service-records/insertion-marker";

export function serviceRecordMutationHeaders(request: NextRequest): Record<string, string> {
    return {
        Authorization: getServiceRecordAuthorization(request),
        ...sessionInsertionHeaders(request.headers.get(SESSION_INSERTION_HEADER)),
    };
}
