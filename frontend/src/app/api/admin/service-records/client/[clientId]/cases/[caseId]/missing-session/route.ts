import { NextRequest } from "next/server";

import { jsonResponse, serverAPIClient } from "@/app/api/admin/service-records/_lib/proxy";
import {
    authRequiredResponse,
    errorResponse,
    getAuthHeaders,
    getAuthToken,
    invalidJsonResponse,
    readJsonObjectBody,
} from "@/lib/api/route-utils";

type RouteParams = { params: Promise<{ clientId: string; caseId: string }> };

async function proxy(request: NextRequest, { params }: RouteParams, method: "GET" | "POST") {
    const token = getAuthToken(request);
    if (!token) return authRequiredResponse();
    const { clientId, caseId } = await params;
    const path = `/admin/service-records/client/${encodeURIComponent(clientId)}/cases/${encodeURIComponent(caseId)}/missing-session`;
    const config = { headers: getAuthHeaders(token) };

    try {
        const response = method === "GET"
            ? await serverAPIClient.get(path, config)
            : await serverAPIClient.post(path, await readJsonObjectBody(request), config);
        return jsonResponse(response.data ?? {}, response.status);
    } catch (error) {
        return invalidJsonResponse(error)
            ?? errorResponse(error, "service record missing session", method === "GET" ? "read" : "mutation");
    }
}

export function GET(request: NextRequest, context: RouteParams) {
    return proxy(request, context, "GET");
}

export function POST(request: NextRequest, context: RouteParams) {
    return proxy(request, context, "POST");
}
