import type { NextRequest } from "next/server";

import { unauthorizedProblemResponse } from "@/lib/api/problem-responses";
import {
  backendJsonResponse,
  errorResponse,
  getAuthHeaders,
  getAuthToken,
  withNoStore,
} from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";

export async function GET(request: NextRequest) {
  try {
    const token = getAuthToken(request);
    if (!token) return unauthorizedProblemResponse();

    const { searchParams } = request.nextUrl;
    const params: Record<string, string> = {};
    for (const key of ["page", "limit"]) {
      const value = searchParams.get(key);
      if (value !== null) params[key] = value;
    }

    const response = await serverAPIClient.get("/clients/dashboard-due", {
      params,
      headers: getAuthHeaders(token),
    });
    return withNoStore(backendJsonResponse(response));
  } catch (error) {
    return errorResponse(error, "fetch dashboard due clients", "read");
  }
}
