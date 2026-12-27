import type { NextRequest } from "next/server";

import { readJsonObjectBody } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import { relayServiceRecord, serviceRecordBadRequest } from "@/lib/api/service-record-auth";

import { serviceRecordMutationHeaders } from "../mutation-headers";
import { isServiceRecordSessionIndex } from "./session-index";

type SessionRoute = { params: Promise<{ token: string; index: string }> };

export async function PUT(request: NextRequest, { params }: SessionRoute) {
    const { token, index } = await params;
    return relayServiceRecord(request, token, "case", "save service record session", async (options) => {
        if (!isServiceRecordSessionIndex(index)) return serviceRecordBadRequest("Invalid session index");
        const body = await readJsonObjectBody(request);
        return serverAPIClient.put(`/service-record/sessions/${index}`, body, {
            ...options,
            headers: { ...options.headers, ...serviceRecordMutationHeaders(request) },
        });
    });
}

export async function DELETE(request: NextRequest, { params }: SessionRoute) {
    const { token, index } = await params;
    return relayServiceRecord(request, token, "case", "delete service record session", async (options) => {
        if (!isServiceRecordSessionIndex(index)) return serviceRecordBadRequest("Invalid session index");
        return serverAPIClient.delete(`/service-record/sessions/${index}`, {
            ...options,
            headers: { ...options.headers, ...serviceRecordMutationHeaders(request) },
        });
    });
}
