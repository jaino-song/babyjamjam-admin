import type { NextRequest } from "next/server";

import { readJsonObjectBody } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import { relayServiceRecord, serviceRecordBadRequest } from "@/lib/api/service-record-auth";

import { serviceRecordMutationHeaders } from "../../mutation-headers";
import { isServiceRecordSessionIndex } from "../session-index";

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string; index: string }> }) {
    const { token, index } = await params;
    return relayServiceRecord(request, token, "case", "submit service record session", async (options) => {
        if (!isServiceRecordSessionIndex(index)) return serviceRecordBadRequest("Invalid session index");
        const body = await readJsonObjectBody(request);
        return serverAPIClient.post(`/service-record/sessions/${index}/submit`, body, {
            ...options,
            headers: { ...options.headers, ...serviceRecordMutationHeaders(request) },
        });
    });
}
