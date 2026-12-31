import { NextRequest } from "next/server";
import { z } from "zod";

import { unauthorizedProblemResponse } from "@/lib/api/problem-responses";
import { serverAPIClient } from "@/lib/api/server";
import {
    backendJsonResponse,
    errorResponse,
    getAuthHeaders,
    getAuthToken,
    parseBody,
    proxyGetRequest,
} from "@/lib/api/route-utils";

type RouteParams = { params: Promise<{ documentId: string }> };

// Mirrors backend SaveContractReviewEditRequestDto. Which keys and values `changes`
// may hold is the backend's rule.
const saveSchema = z
    .object({
        revision: z.number().int().min(1),
        changes: z.record(z.string(), z.unknown()),
    })
    .passthrough();

function backendPath(documentId: string): string {
    return `/eformsign-docs/${encodeURIComponent(documentId)}/review-edit`;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
    const { documentId } = await params;
    return proxyGetRequest(request, backendPath(documentId), "read contract review edit values");
}

export async function POST(request: NextRequest, { params }: RouteParams) {
    try {
        const token = getAuthToken(request);
        if (!token) {
            return unauthorizedProblemResponse();
        }

        const { data, response: invalid } = await parseBody(saveSchema, request);
        if (invalid) return invalid;

        const { documentId } = await params;
        const response = await serverAPIClient.post(backendPath(documentId), data, {
            headers: getAuthHeaders(token),
            // The save drives a headless editor and reads the document back, so it
            // needs the same headroom as finalize-headless.
            timeout: 170_000,
        });

        return backendJsonResponse(response);
    } catch (error) {
        return errorResponse(error, "save contract review edit", "mutation");
    }
}
