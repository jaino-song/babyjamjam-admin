import { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";
import {
    authRequiredResponse,
    backendJsonResponse,
    errorResponse,
    getAuthHeaders,
    getAuthToken,
    withNoStore,
} from "@/lib/api/route-utils";

export async function GET(request: NextRequest) {
  try {
    const token = getAuthToken(request);
    if (!token) {
      return authRequiredResponse();
    }

    const page = request.nextUrl.searchParams.get("page");
    const limit = request.nextUrl.searchParams.get("limit");
    const params: Record<string, string> = {};
    if (page !== null) params.page = page;
    if (limit !== null) params.limit = limit;

    const response = await serverAPIClient.get("/clients/dashboard-due", {
      params,
      headers: getAuthHeaders(token),
    });

    return withNoStore(backendJsonResponse(response));
  } catch (error) {
    return errorResponse(error, "fetch dashboard due", "read");
  }
}
