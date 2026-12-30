import type { NextRequest } from "next/server";

import { readJsonObjectBody } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import { relayServiceRecord } from "@/lib/api/service-record-auth";

import { serviceRecordMutationHeaders } from "../sessions/mutation-headers";

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    return relayServiceRecord(request, token, "case", "update missing service record session", async (options) => {
        const body = await readJsonObjectBody(request);
        return serverAPIClient.post("/service-record/missing-session", body, {
            ...options,
            headers: { ...options.headers, ...serviceRecordMutationHeaders(request) },
        });
    });
}
