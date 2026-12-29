import { NextRequest, NextResponse } from "next/server";

import { serverAPIClient } from "@/lib/api/server";
import { authRequiredResponse, errorResponse, proxyGetRequest } from "@/lib/api/route-utils";

type RouteParams = { params: Promise<{ documentId: string }> };

function backendPath(documentId: string): string {
    return `/eformsign-docs/${encodeURIComponent(documentId)}/review-edit`;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
    const { documentId } = await params;
    return proxyGetRequest(request, backendPath(documentId), "read contract review edit values");
}

export async function POST(request: NextRequest, { params }: RouteParams) {
    try {
        const token = request.cookies.get("auth_token")?.value;
        if (!token) {
            return authRequiredResponse();
        }

        const { documentId } = await params;
        const body = await request.json();

        const response = await serverAPIClient.post(backendPath(documentId), body, {
            headers: { Authorization: `Bearer ${token}` },
            // The save drives a headless editor and reads the document back, so it
            // needs the same headroom as finalize-headless.
            timeout: 170_000,
        });

        return NextResponse.json(response.data);
    } catch (error) {
        return errorResponse(error, "save contract review edit", "mutation");
    }
}
