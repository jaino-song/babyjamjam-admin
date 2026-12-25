import { NextRequest } from "next/server";
import { serverAPIClient } from "@/lib/api/server";
import { backendJsonResponse, errorResponse, withNoStore } from "@/lib/api/route-utils";
import { serviceRecordMutationHeaders } from "../mutation-headers";

type RouteContext = { params: Promise<{ token: string; index: string }> };

export async function PUT(request: NextRequest, { params }: RouteContext) {
    const { index } = await params;
    try {
        const body = await request.json().catch(() => ({}));
        const response = await serverAPIClient.put(
            `/service-record/sessions/${encodeURIComponent(index)}`,
            body,
            { headers: serviceRecordMutationHeaders(request) },
        );
        return withNoStore(backendJsonResponse(response));
    } catch (error) {
        return errorResponse(error, "save service record session");
    }
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
    const { index } = await params;
    try {
        const response = await serverAPIClient.delete(
            `/service-record/sessions/${encodeURIComponent(index)}`,
            { headers: serviceRecordMutationHeaders(request) },
        );
        return withNoStore(backendJsonResponse(response));
    } catch (error) {
        return errorResponse(error, "delete service record session");
    }
}
