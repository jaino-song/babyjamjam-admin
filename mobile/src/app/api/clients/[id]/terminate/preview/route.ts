import type { NextRequest } from "next/server";

import { unauthorizedProblemResponse } from "@/lib/api/problem-responses";
import { backendJsonResponse, errorResponse, getAuthHeaders, getAuthToken } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import { invalidClientIdResponse, isValidClientId } from "../../../client-route-utils";

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
    const token = getAuthToken(request);
    if (!token) return unauthorizedProblemResponse();

    const { id } = await params;
    if (!isValidClientId(id)) return invalidClientIdResponse();

    try {
        const backendResponse = await serverAPIClient.post(`/clients/${id}/terminate/preview`, undefined, {
            headers: getAuthHeaders(token),
        });
        return backendJsonResponse(backendResponse);
    } catch (error) {
        return errorResponse(error, "preview client termination", "mutation");
    }
}
