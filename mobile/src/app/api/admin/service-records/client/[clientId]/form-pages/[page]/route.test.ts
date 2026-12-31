/** @jest-environment node */
import { NextRequest } from "next/server";

import { createProblemDetails } from "@babyjamjam/shared";

import { encodeTestPng } from "@/features/service-records/form/form-pixels.testing";
import { serverAPIClient } from "@/lib/api/server";

import { GET } from "./route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { get: jest.fn() } }));

const upstreamGet = jest.mocked(serverAPIClient.get);
const CASE_ID = "123e4567-e89b-42d3-a456-426614174000";
const STAMP = "0123456789abcdef0123456789abcdef";
const HEADERS = {
    "content-type": "image/png",
    "x-form-page-count": "3",
    "x-form-stamp": STAMP,
};
const white = [255, 255, 255] as const;

function requestPage(page = "2", query = `caseId=${CASE_ID}`, authenticated = true, clientId = "12") {
    const request = new NextRequest(
        `http://localhost/api/admin/service-records/client/${clientId}/form-pages/${encodeURIComponent(page)}?${query}`,
        { headers: authenticated ? { cookie: "auth_token=token-1" } : {} },
    );
    return GET(request, { params: Promise.resolve({ clientId, page }) });
}

let pagePng: Buffer;
let wrongSizePng: Buffer;

beforeAll(() => {
    pagePng = Buffer.from(encodeTestPng(1654, 2341, () => white));
    wrongSizePng = Buffer.from(encodeTestPng(1653, 2341, () => white));
});

beforeEach(() => {
    upstreamGet.mockReset();
});

async function expectValidPage(query?: string) {
    upstreamGet.mockResolvedValueOnce({
        status: 200,
        data: pagePng,
        headers: { ...HEADERS, "cache-control": "public", "x-unrelated": "ignored" },
    });

    const response = await requestPage("2", query);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("X-Form-Page-Count")).toBe("3");
    expect(response.headers.get("X-Form-Stamp")).toBe(STAMP);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-Unrelated")).toBeNull();
    expect(Buffer.from(await response.arrayBuffer())).toEqual(pagePng);
    expect(upstreamGet).toHaveBeenCalledTimes(1);
    expect(upstreamGet).toHaveBeenCalledWith("/admin/service-records/client/12/form-pages/2", {
        headers: { Authorization: "Bearer token-1" },
        params: { caseId: CASE_ID },
        responseType: "arraybuffer",
    });
}

async function runPositiveControl() {
    await expectValidPage();
    upstreamGet.mockClear();
}

describe("GET form page eligibility", () => {
    it("accepts a session and valid route inputs and forwards only caseId", async () => {
        await expectValidPage(`caseId=${CASE_ID}&unrelated=ignored`);
    });

    it("requires a session before calling upstream", async () => {
        await runPositiveControl();
        const response = await requestPage("2", undefined, false);

        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ code: "AUTH_REQUIRED" });
        expect(upstreamGet).not.toHaveBeenCalled();
    });

    it.each<[name: string, page: string, query: string, pointer: string, clientId: string]>([
        ["invalid clientId", "2", `caseId=${CASE_ID}`, "/clientId", "abc"],
        ["zero page", "0", `caseId=${CASE_ID}`, "/page", "12"],
        ["negative page", "-1", `caseId=${CASE_ID}`, "/page", "12"],
        ["fractional page", "1.5", `caseId=${CASE_ID}`, "/page", "12"],
        ["nonnumeric page", "x", `caseId=${CASE_ID}`, "/page", "12"],
        ["hexadecimal page", "0x2", `caseId=${CASE_ID}`, "/page", "12"],
        ["exponent-form page", "1e1", `caseId=${CASE_ID}`, "/page", "12"],
        ["invalid caseId", "2", "caseId=invalid", "/caseId", "12"],
        ["missing caseId", "2", "", "/caseId", "12"],
        ["duplicate caseId", "2", `caseId=${CASE_ID}&caseId=${CASE_ID}`, "/caseId", "12"],
    ])("rejects %s before calling upstream", async (_name, page, query, pointer, clientId) => {
        await runPositiveControl();
        const response = await requestPage(page, query, true, clientId);

        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
            code: "VALIDATION_FAILED",
            errors: [expect.objectContaining({ pointer })],
        });
        expect(upstreamGet).not.toHaveBeenCalled();
    });
});

describe("GET form page upstream contract", () => {
    it("accepts a complete 200 PNG with both headers, byte for byte", async () => {
        await expectValidPage();
    });

    it("passes through an ArrayBuffer PNG without checking the IDAT CRC", async () => {
        const data = Uint8Array.from(pagePng);
        data[data.length - 13] ^= 1; // Only the last byte of the IDAT CRC, before IEND.
        upstreamGet.mockResolvedValueOnce({ status: 200, data: data.buffer, headers: HEADERS });

        const response = await requestPage();

        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(data);
    });

    it.each([
        { name: "incorrect signature", body: () => Buffer.concat([Buffer.from([0]), pagePng.subarray(1)]) },
        { name: "signature only", body: () => pagePng.subarray(0, 8) },
        { name: "truncated inside IDAT", body: () => pagePng.subarray(0, Math.floor(pagePng.length / 2)) },
        {
            name: "signature, IHDR and IEND without IDAT",
            body: () => Buffer.concat([pagePng.subarray(0, 33), pagePng.subarray(-12)]),
        },
        { name: "wrong width", body: () => wrongSizePng },
        { name: "wrong height", body: () => Buffer.from(encodeTestPng(1654, 2340, () => white)) },
        {
            name: "IHDX instead of IHDR",
            body: () => {
                const png = Buffer.from(pagePng);
                png.write("IHDX", 12, 4, "ascii");
                return png;
            },
        },
        {
            name: "IEND with a four-byte payload",
            body: () => {
                // Length 4, type IEND, four zero data bytes, then their chunk CRC.
                const nonemptyIend = Buffer.from("0000000449454e4400000000dde2c9e4", "hex");
                return Buffer.concat([pagePng.subarray(0, -12), nonemptyIend]);
            },
        },
        { name: "wrong MIME type", headers: { ...HEADERS, "content-type": "application/json" } },
        { name: "PNG MIME prefix only", headers: { ...HEADERS, "content-type": "image/png-other" } },
        { name: "missing stamp", headers: { "content-type": "image/png", "x-form-page-count": "3" } },
        { name: "missing count", headers: { "content-type": "image/png", "x-form-stamp": STAMP } },
        { name: "206 with a complete PNG", status: 206 },
        { name: "complete IDAT without IEND", body: () => pagePng.subarray(0, -12) },
        { name: "one byte after IEND", body: () => Buffer.concat([pagePng, Buffer.from([0])]) },
    ])("returns a 502 problem for $name", async ({ body, headers, status }) => {
        await runPositiveControl();
        upstreamGet.mockResolvedValueOnce({
            status: status ?? 200,
            data: body ? body() : pagePng,
            headers: headers ?? HEADERS,
        });

        const response = await requestPage();

        expect(response.status).toBe(502);
        expect(response.headers.get("Content-Type")).toBe("application/problem+json");
        expect(response.headers.get("Cache-Control")?.split(/,\s*/)).toContain("no-store");
        expect(await response.json()).toMatchObject({
            code: "UPSTREAM_INVALID_RESPONSE", status: 502, outcome: "NOT_APPLIED",
        });
    });

    it.each<{ name: string; count: string; stamp: string; expectedStatus: 200 | 502 }>([
        { name: "valid count and stamp", count: "3", stamp: STAMP, expectedStatus: 200 },
        { name: "uppercase hex stamp", count: "3", stamp: STAMP.toUpperCase(), expectedStatus: 200 },
        { name: "nonnumeric count", count: "abc", stamp: STAMP, expectedStatus: 502 },
        { name: "zero count", count: "0", stamp: STAMP, expectedStatus: 502 },
        { name: "fractional count", count: "1.5", stamp: STAMP, expectedStatus: 502 },
        { name: "exponent-form count", count: "3e0", stamp: STAMP, expectedStatus: 502 },
        { name: "signed count", count: "+1", stamp: STAMP, expectedStatus: 502 },
        { name: "empty count", count: "", stamp: STAMP, expectedStatus: 502 },
        { name: "unsafe integer count", count: "9007199254740992", stamp: STAMP, expectedStatus: 502 },
        { name: "short stamp", count: "3", stamp: "a".repeat(31), expectedStatus: 502 },
        { name: "long stamp", count: "3", stamp: "a".repeat(33), expectedStatus: 502 },
        { name: "nonhex stamp", count: "3", stamp: "a".repeat(31) + "g", expectedStatus: 502 },
        { name: "empty stamp", count: "3", stamp: "", expectedStatus: 502 },
    ])("checks the upstream page headers for $name", async ({ count, stamp, expectedStatus }) => {
        upstreamGet.mockResolvedValueOnce({
            status: 200,
            data: pagePng,
            headers: { ...HEADERS, "x-form-page-count": count, "x-form-stamp": stamp },
        });

        const response = await requestPage();

        expect(response.status).toBe(expectedStatus);
        if (expectedStatus === 200) {
            expect(response.headers.get("Content-Type")).toBe("image/png");
            expect(response.headers.get("Cache-Control")).toBe("private, no-store");
            expect(response.headers.get("X-Form-Page-Count")).toBe(count);
            expect(response.headers.get("X-Form-Stamp")).toBe(stamp);
            expect(Buffer.from(await response.arrayBuffer())).toEqual(pagePng);
        } else {
            expect(response.headers.get("Content-Type")).toBe("application/problem+json");
            expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
            expect(response.headers.get("X-Form-Page-Count")).toBeNull();
            expect(response.headers.get("X-Form-Stamp")).toBeNull();
            expect(await response.json()).toMatchObject({
                code: "UPSTREAM_INVALID_RESPONSE", status: 502, outcome: "NOT_APPLIED",
            });
        }
    });

    it.each([
        [403, "ACCESS_DENIED"],
        [404, "RESOURCE_NOT_FOUND"],
        [503, "DEPENDENCY_UNAVAILABLE"],
    ] as const)("preserves buffered upstream error %d (%s) without caching", async (status, code) => {
        await runPositiveControl();
        const problem = createProblemDetails({ code, requestId: "form-page-test", outcome: "NOT_APPLIED" });
        upstreamGet.mockRejectedValueOnce({ response: { status, data: Buffer.from(JSON.stringify(problem)) } });

        const response = await requestPage();

        expect(response.status).toBe(status);
        expect(response.headers.get("Cache-Control")?.split(/,\s*/)).toContain("no-store");
        expect(await response.json()).toMatchObject({ code, status });
    });
});
