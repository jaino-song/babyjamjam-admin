import { isServiceRecordBundleToken, SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "@babyjamjam/shared/message/service-record-links";
import { SERVICE_RECORD_CASE_ID_HEADER, SERVICE_RECORD_LINK_HEADER } from "@babyjamjam/shared/types/service-record";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import {
    backendJsonResponse,
    errorResponse,
    getUpstreamErrorStatus,
    invalidJsonResponse,
    upstreamJsonErrorResponse,
    withNoStore,
} from "@/lib/api/route-utils";
import { getServerRuntimeConfig } from "@/lib/env";

export const SERVICE_RECORD_ACCESS_COOKIE = "service_record_access";

const SERVICE_RECORD_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
const ACCESS_TOKEN = /^[A-Za-z0-9._~+/-]+=*$/;
const CASE_ID = z.guid();

export const serviceRecordUpstreamOptions = {
    maxRedirects: 0,
    validateStatus: (status: number) => status >= 200 && status < 300,
    headers: { "Cache-Control": "no-store, no-cache" },
};

export function isServiceRecordLinkToken(token: string): boolean {
    if (token.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)) {
        return isServiceRecordBundleToken(token);
    }
    // Legacy links are opaque URL-safe values. Preserve their exact spelling.
    return token.length > 0 && !/[^A-Za-z0-9_-]/.test(token);
}

export function isServiceRecordAccessToken(value: unknown): value is string {
    return typeof value === "string" && ACCESS_TOKEN.test(value);
}

function getServiceRecordAuthorization(request: NextRequest, isBundle: boolean): string | null {
    const authorization = request.headers.get("authorization");
    if (authorization !== null) {
        // Explicit credentials have no cookie fallback. New bundle sessions use the cookie only.
        const accessToken = /^Bearer[ \t]+(\S+)$/i.exec(authorization)?.[1];
        return !isBundle && isServiceRecordAccessToken(accessToken) ? `Bearer ${accessToken}` : null;
    }

    const accessToken = request.cookies.get(SERVICE_RECORD_ACCESS_COOKIE)?.value;
    return isServiceRecordAccessToken(accessToken) ? `Bearer ${accessToken}` : null;
}

export function setServiceRecordAccessCookie(
    response: NextResponse,
    linkToken: string,
    accessToken: string,
): void {
    response.cookies.set(SERVICE_RECORD_ACCESS_COOKIE, accessToken, {
        httpOnly: true,
        maxAge: SERVICE_RECORD_COOKIE_MAX_AGE_SECONDS,
        path: `/api/service-record/${encodeURIComponent(linkToken)}`,
        sameSite: "lax",
        secure: getServerRuntimeConfig().isProductionNodeEnv,
    });
}

export function serviceRecordBadRequest(message: string): NextResponse {
    return withNoStore(NextResponse.json({ code: "VALIDATION_FAILED", error: message }, { status: 400 }));
}

type ServiceRecordRelayOptions = Omit<typeof serviceRecordUpstreamOptions, "headers"> & {
    headers: Record<string, string>;
};

export async function relayServiceRecord(
    request: NextRequest,
    linkToken: string,
    scope: "case" | "link",
    operation: string,
    callBackend: (options: ServiceRecordRelayOptions) => Promise<{ status: number; data: unknown } | NextResponse>,
): Promise<NextResponse> {
    if (!isServiceRecordLinkToken(linkToken)) {
        return serviceRecordBadRequest("Invalid service record link");
    }

    const isBundle = isServiceRecordBundleToken(linkToken);
    const authorization = getServiceRecordAuthorization(request, isBundle);
    if (authorization === null) {
        return withNoStore(NextResponse.json({ code: "AUTH_REQUIRED" }, { status: 401 }));
    }

    const caseId = scope === "case" ? request.headers.get(SERVICE_RECORD_CASE_ID_HEADER) : null;
    if (scope === "case" && (isBundle || caseId !== null) && !CASE_ID.safeParse(caseId).success) {
        return serviceRecordBadRequest(`Supply one UUID in ${SERVICE_RECORD_CASE_ID_HEADER}`);
    }

    try {
        const response = await callBackend({
            ...serviceRecordUpstreamOptions,
            headers: {
                ...serviceRecordUpstreamOptions.headers,
                Authorization: authorization,
                [SERVICE_RECORD_LINK_HEADER]: linkToken,
                ...(caseId !== null ? { [SERVICE_RECORD_CASE_ID_HEADER]: caseId } : {}),
            },
        });
        return withNoStore(response instanceof NextResponse ? response : backendJsonResponse(response));
    } catch (error) {
        const invalidBody = invalidJsonResponse(error);
        if (invalidBody) return invalidBody;
        const status = getUpstreamErrorStatus(error, 0);
        if (status === 0) return withNoStore(upstreamJsonErrorResponse());
        return errorResponse(error, operation, request.method === "GET" ? "read" : "mutation");
    }
}
