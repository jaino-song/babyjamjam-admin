import { NextRequest, NextResponse } from "next/server";

import { serverAPIClient } from "@/lib/api/server";
import {
    authRequiredResponse,
    errorResponse,
    getAuthHeaders,
    getAuthToken,
} from "@/lib/api/route-utils";

// GET /api/clients/document-summary - Clients whose e-documents need attention
export async function GET(request: NextRequest) {
    try {
        const token = getAuthToken(request);
        if (!token) {
            return authRequiredResponse();
        }

        const response = await serverAPIClient.get("/clients/document-summary", {
            headers: getAuthHeaders(token),
        });

        return NextResponse.json(response.data, { status: response.status ?? 200 });
    } catch (error) {
        return errorResponse(error, "fetch client document summary", "read");
    }
}
