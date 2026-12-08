/** @jest-environment node */
import { api } from "@/lib/api/client";

import { fetchServiceRecordFormPages, ServiceRecordFormChangedError } from "./form-pages.api";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));

const get = jest.mocked(api.get);
const CASE_ID = "123e4567-e89b-42d3-a456-426614174000";
const STAMP = "0123456789abcdef0123456789abcdef";
const OTHER_STAMP = "fedcba9876543210fedcba9876543210";

function response(page: number, count = "3", stamp = STAMP) {
    return {
        data: Uint8Array.of(page, page + 30).buffer,
        headers: { "x-form-page-count": count, "x-form-stamp": stamp },
    };
}

function deferredPage() {
    // The Promise constructor calls the executor synchronously.
    let resolve!: (value: ReturnType<typeof response>) => void;
    const promise = new Promise<ReturnType<typeof response>>((done) => { resolve = done; });
    return { promise, resolve };
}

beforeEach(() => {
    get.mockReset();
});

describe("fetchServiceRecordFormPages", () => {
    it("loads three pages strictly in sequence under one snapshot and preserves their bytes", async () => {
        const signal = new AbortController().signal;
        const first = deferredPage();
        const second = deferredPage();
        const third = response(3);
        get.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValueOnce(third);

        const pages = fetchServiceRecordFormPages(523, CASE_ID, signal);

        expect(get).toHaveBeenCalledTimes(1);
        first.resolve(response(1));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(get).toHaveBeenCalledTimes(2);
        second.resolve(response(2));
        await expect(pages).resolves.toEqual([
            Uint8Array.of(1, 31), Uint8Array.of(2, 32), Uint8Array.of(3, 33),
        ]);
        expect(get).toHaveBeenCalledTimes(3);
        for (const n of [1, 2, 3]) {
            expect(get).toHaveBeenNthCalledWith(n, `/admin/service-records/client/523/form-pages/${n}?caseId=${CASE_ID}`, {
                responseType: "arraybuffer", signal,
            });
        }
    });

    it.each([
        ["stamp", "3", OTHER_STAMP],
        ["count", "4", STAMP],
    ])("discards the load without requesting page 3 when page 2 changes the %s", async (_name, count, stamp) => {
        get.mockResolvedValueOnce(response(1)).mockResolvedValueOnce(response(2, count, stamp));

        await expect(fetchServiceRecordFormPages(523, CASE_ID, new AbortController().signal))
            .rejects.toBeInstanceOf(ServiceRecordFormChangedError);
        expect(get).toHaveBeenCalledTimes(2);
        expect(get).toHaveBeenLastCalledWith(expect.stringContaining("/form-pages/2?"), expect.anything());
    });

    it("accepts count 1 and returns without requesting a second page", async () => {
        get.mockResolvedValueOnce(response(1, "1"));

        await expect(fetchServiceRecordFormPages(523, CASE_ID, new AbortController().signal))
            .resolves.toEqual([Uint8Array.of(1, 31)]);
        expect(get).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["missing count", { "x-form-stamp": STAMP }],
        ["zero count", { "x-form-page-count": "0", "x-form-stamp": STAMP }],
        ["fractional count", { "x-form-page-count": "1.5", "x-form-stamp": STAMP }],
        ["exponent-form count", { "x-form-page-count": "3e0", "x-form-stamp": STAMP }],
        ["missing stamp", { "x-form-page-count": "1" }],
        ["invalid stamp", { "x-form-page-count": "1", "x-form-stamp": "not-a-stamp" }],
    ])("rejects a page with %s", async (_name, headers) => {
        get.mockResolvedValueOnce({ ...response(1), headers });

        await expect(fetchServiceRecordFormPages(523, CASE_ID, new AbortController().signal)).rejects.toThrow();
        expect(get).toHaveBeenCalledTimes(1);
    });

    it("rejects a missing stamp on a later page without requesting page 3", async () => {
        get.mockResolvedValueOnce(response(1)).mockResolvedValueOnce({
            ...response(2), headers: { "x-form-page-count": "3" },
        });

        await expect(fetchServiceRecordFormPages(523, CASE_ID, new AbortController().signal)).rejects.toThrow();
        expect(get).toHaveBeenCalledTimes(2);
    });
});
