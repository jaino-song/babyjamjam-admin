import { getReadRetryDelay, isTransientReadStatus, MAX_READ_RETRIES, READ_ATTEMPT_TIMEOUT_MS } from "./transient-read";

describe("service-record transient reads", () => {
    it("limits each read attempt to 20 seconds", () => {
        expect(READ_ATTEMPT_TIMEOUT_MS).toBe(20_000);
    });

    it("allows up to three retries with one-, two- and four-second delays", () => {
        expect(MAX_READ_RETRIES).toBe(3);
        expect([0, 1, 2].map(getReadRetryDelay)).toEqual([1000, 2000, 4000]);
    });

    it.each([408, 500, 503])("retries status %i", (status) => {
        expect(isTransientReadStatus(status)).toBe(true);
    });

    it.each([200, 401, 403, 404, 410, 429])("does not retry status %i", (status) => {
        expect(isTransientReadStatus(status)).toBe(false);
    });
});
