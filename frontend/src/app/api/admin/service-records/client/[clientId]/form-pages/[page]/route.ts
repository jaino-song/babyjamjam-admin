import { NextRequest, NextResponse } from "next/server";

import {
    authRequiredResponse,
    errorResponse,
    getAuthHeaders,
    getAuthToken,
    localValidationProblemResponse,
    upstreamStatusProblemResponse,
} from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";

type RouteParams = { params: Promise<{ clientId: string; page: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTEXT = "fetch service record form page";
const PNG_WIDTH = 1654;
const PNG_HEIGHT = 2341;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PNG_CHUNK_OVERHEAD = 12;
const IHDR = 0x49484452;
const IDAT = 0x49444154;
const IEND = 0x49454e44;

function isFormPng(bytes: Uint8Array): boolean {
    if (bytes.length < 33 || !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(8) !== 13 || view.getUint32(12) !== IHDR
        || view.getUint32(16) !== PNG_WIDTH || view.getUint32(20) !== PNG_HEIGHT) return false;

    // Check framing only. Never inflate image data or validate CRCs in the BFF.
    let hasIdat = false;
    for (let offset = PNG_SIGNATURE.length; offset + PNG_CHUNK_OVERHEAD <= bytes.length;) {
        const length = view.getUint32(offset);
        const type = view.getUint32(offset + 4);
        const next = offset + PNG_CHUNK_OVERHEAD + length;
        if (next > bytes.length) return false;
        if (type === IDAT) hasIdat = true;
        if (type === IEND) return hasIdat && length === 0 && next === bytes.length;
        offset = next;
    }
    return false;
}

export async function GET(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
    const token = getAuthToken(request);
    if (!token) return authRequiredResponse();

    const { clientId, page } = await params;
    const pageNumber = Number(page);
    if (/[^0-9]/.test(page) || !Number.isSafeInteger(pageNumber) || pageNumber < 1) {
        return localValidationProblemResponse([
            { pointer: "/page", code: "INVALID_FORMAT", detail: "요청한 페이지는 1 이상의 정수여야 해요.", location: "path" },
        ]);
    }
    const [caseId, ...duplicateCaseIds] = request.nextUrl.searchParams.getAll("caseId");
    if (caseId?.length !== 36 || !UUID.test(caseId) || duplicateCaseIds.length > 0) {
        return localValidationProblemResponse([
            { pointer: "/caseId", code: "INVALID_FORMAT", detail: "아기 제공기록지 한 건을 선택해 주세요.", location: "query" },
        ]);
    }

    try {
        const response = await serverAPIClient.get<unknown>(
            `/admin/service-records/client/${encodeURIComponent(clientId)}/form-pages/${pageNumber}`,
            { headers: getAuthHeaders(token), params: { caseId }, responseType: "arraybuffer" },
        );
        if (response.status >= 400) return errorResponse({ response }, CONTEXT, "read");

        const { data, headers } = response;
        const contentType = headers["content-type"];
        const count = headers["x-form-page-count"];
        const stamp = headers["x-form-stamp"];
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data)
            : data instanceof Uint8Array && data.buffer instanceof ArrayBuffer
                ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
        if (response.status !== 200 || typeof contentType !== "string"
            || contentType.split(";", 1)[0]?.trim().toLowerCase() !== "image/png"
            || typeof count !== "string" || typeof stamp !== "string"
            || !bytes || !isFormPng(bytes)) {
            return upstreamStatusProblemResponse(502, CONTEXT, "NOT_APPLIED", "read");
        }

        return new NextResponse(bytes, {
            status: 200,
            headers: {
                "Content-Type": "image/png",
                "X-Form-Page-Count": count,
                "X-Form-Stamp": stamp,
                "Cache-Control": "private, no-store",
            },
        });
    } catch (error) {
        return errorResponse(error, CONTEXT, "read");
    }
}
