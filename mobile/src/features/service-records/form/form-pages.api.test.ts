/** @jest-environment node */
import { authenticatedFetch } from "@/lib/api/authenticated-fetch";

import { fetchServiceRecordFormPages, ServiceRecordFormChangedError } from "./form-pages.api";

jest.mock("@/lib/api/authenticated-fetch", () => ({ authenticatedFetch: jest.fn() }));

const get = jest.mocked(authenticatedFetch);
const CASE_ID = "123e4567-e89b-42d3-a456-426614174000";
const STAMP = "0123456789abcdef0123456789abcdef";
const OTHER_STAMP = "fedcba9876543210fedcba9876543210";
const PAGE_URLS = [
    "/api/admin/service-records/client/523/form-pages/1?caseId=123e4567-e89b-42d3-a456-426614174000",
    "/api/admin/service-records/client/523/form-pages/2?caseId=123e4567-e89b-42d3-a456-426614174000",
    "/api/admin/service-records/client/523/form-pages/3?caseId=123e4567-e89b-42d3-a456-426614174000",
    "/api/admin/service-records/client/523/form-pages/4?caseId=123e4567-e89b-42d3-a456-426614174000",
];

function response(page: number, count = "3", stamp = STAMP) {
    return new Response(Uint8Array.of(page, page + 30), {
        headers: { "x-form-page-count": count, "x-form-stamp": stamp },
    });
}

function deferred<T>() {
    // The Promise constructor calls the executor synchronously.
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
}

function flushQueue(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

function expectPageCalls(signal: AbortSignal, count: number) {
    expect(get).toHaveBeenCalledTimes(count);
    for (let index = 0; index < count; index += 1) {
        expect(get).toHaveBeenNthCalledWith(index + 1, PAGE_URLS[index], {
            cache: "no-store", credentials: "include", signal,
        });
        expect(get.mock.calls[index][1]?.signal).toBe(signal);
    }
}

async function expectSinglePage(signal: AbortSignal) {
    get.mockResolvedValueOnce(response(1, "1"));

    await expect(fetchServiceRecordFormPages(523, CASE_ID, signal))
        .resolves.toEqual([Uint8Array.of(1, 31)]);
    expectPageCalls(signal, 1);
}

beforeEach(() => {
    get.mockReset();
});

describe("fetchServiceRecordFormPages", () => {
    it("waits for each of four page bodies before requesting the next and preserves their bytes", async () => {
        const signal = new AbortController().signal;
        const expected = [
            Uint8Array.of(1, 31), Uint8Array.of(2, 32), Uint8Array.of(3, 33), Uint8Array.of(4, 34),
        ];
        const fixtures = expected.map((bytes) => {
            const headers = deferred<Response>();
            const body = deferred<ArrayBuffer>();
            const answer = new Response(null, {
                headers: { "x-form-page-count": "4", "x-form-stamp": STAMP },
            });
            const read = jest.spyOn(answer, "arrayBuffer").mockReturnValue(body.promise);
            get.mockReturnValueOnce(headers.promise);
            return {
                sendHeaders: () => headers.resolve(answer),
                sendBody: () => body.resolve(bytes.buffer),
                read,
            };
        });

        const pages = fetchServiceRecordFormPages(523, CASE_ID, signal);

        try {
            for (const [index, fixture] of fixtures.entries()) {
                const page = index + 1;
                expectPageCalls(signal, page);
                expect(fixture.read).not.toHaveBeenCalled();

                fixture.sendHeaders();
                await flushQueue();
                expectPageCalls(signal, page);
                expect(fixture.read).toHaveBeenCalledTimes(1);

                fixture.sendBody();
                await flushQueue();
                expectPageCalls(signal, Math.min(page + 1, fixtures.length));
            }

            await expect(pages).resolves.toEqual(expected);
        } finally {
            // Release all pending work even if a sequencing assertion fails.
            for (const fixture of fixtures) {
                fixture.sendHeaders();
                fixture.sendBody();
            }
            await pages.catch(() => undefined);
        }
    });

    it.each([
        ["stamp", "3", OTHER_STAMP],
        ["count", "4", STAMP],
    ])("discards the load without requesting page 3 when page 2 changes the %s", async (_name, count, stamp) => {
        const signal = new AbortController().signal;
        get.mockResolvedValueOnce(response(1)).mockResolvedValueOnce(response(2)).mockResolvedValueOnce(response(3));

        await expect(fetchServiceRecordFormPages(523, CASE_ID, signal))
            .resolves.toEqual([Uint8Array.of(1, 31), Uint8Array.of(2, 32), Uint8Array.of(3, 33)]);
        expectPageCalls(signal, 3);
        get.mockClear();

        get.mockResolvedValueOnce(response(1)).mockResolvedValueOnce(response(2, count, stamp))
            .mockResolvedValueOnce(response(3));

        await expect(fetchServiceRecordFormPages(523, CASE_ID, signal))
            .rejects.toBeInstanceOf(ServiceRecordFormChangedError);
        expectPageCalls(signal, 2);
    });

    it("accepts count 1 and returns without requesting a second page", async () => {
        await expectSinglePage(new AbortController().signal);
    });

    it.each<{ name: string; headers: Record<string, string>; status?: number }>([
        { name: "missing count", headers: { "x-form-stamp": STAMP } },
        { name: "zero count", headers: { "x-form-page-count": "0", "x-form-stamp": STAMP } },
        { name: "nonnumeric count", headers: { "x-form-page-count": "abc", "x-form-stamp": STAMP } },
        { name: "fractional count", headers: { "x-form-page-count": "1.5", "x-form-stamp": STAMP } },
        { name: "exponent-form count", headers: { "x-form-page-count": "3e0", "x-form-stamp": STAMP } },
        { name: "missing stamp", headers: { "x-form-page-count": "1" } },
        { name: "short stamp", headers: { "x-form-page-count": "1", "x-form-stamp": "a".repeat(31) } },
        { name: "long stamp", headers: { "x-form-page-count": "1", "x-form-stamp": "a".repeat(33) } },
        { name: "nonhex stamp", headers: { "x-form-page-count": "1", "x-form-stamp": "a".repeat(31) + "g" } },
        { name: "non-OK response", headers: { "x-form-page-count": "1", "x-form-stamp": STAMP }, status: 503 },
    ])(
        "rejects a page with $name without reading the body", async ({ headers, status }) => {
            const signal = new AbortController().signal;
            await expectSinglePage(signal);
            get.mockClear();

            const answer = new Response(Uint8Array.of(1, 31), { headers, status });
            const read = jest.spyOn(answer, "arrayBuffer");
            get.mockResolvedValueOnce(answer);

            await expect(fetchServiceRecordFormPages(523, CASE_ID, signal)).rejects.toThrow();
            expectPageCalls(signal, 1);
            expect(read).not.toHaveBeenCalled();
        },
    );

    it("rejects a missing stamp on a later page without requesting page 3", async () => {
        const signal = new AbortController().signal;
        await expectSinglePage(signal);
        get.mockClear();

        get.mockResolvedValueOnce(response(1)).mockResolvedValueOnce(new Response(Uint8Array.of(2, 32), {
            headers: { "x-form-page-count": "3" },
        }));

        await expect(fetchServiceRecordFormPages(523, CASE_ID, signal)).rejects.toThrow();
        expectPageCalls(signal, 2);
    });
});
