import { NextRequest } from "next/server";
import { z } from "zod";

import { unauthorizedProblemResponse } from "@/lib/api/problem-responses";
import {
    backendJsonResponse,
    errorResponse,
    getAuthHeaders,
    getAuthToken,
    parseBody,
} from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import { invalidClientIdResponse, isValidClientId } from "../../../client-route-utils";

type RouteParams = { params: Promise<{ id: string }> };

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const previewSchema = z.object({
    endDate: dateSchema,
    expectedEndDate: dateSchema.nullable().optional(),
});

export async function POST(request: NextRequest, { params }: RouteParams) {
    const token = getAuthToken(request);
    if (!token) return unauthorizedProblemResponse();

    const { id } = await params;
    if (!isValidClientId(id)) return invalidClientIdResponse();

    const { data, response } = await parseBody(previewSchema, request);
    if (response) return response;

    try {
        const backendResponse = await serverAPIClient.post(`/clients/${id}/end-date-change/preview`, data, {
            headers: getAuthHeaders(token),
        });
        return backendJsonResponse(backendResponse);
    } catch (error) {
        return errorResponse(error, "preview client end date change", "mutation");
    }
}
