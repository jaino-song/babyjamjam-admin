import { getApplicationSessionRefreshGeneration, refreshApplicationSession } from "../session-refresh";

describe("app session refresh generation", () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();

    beforeEach(() => {
        window.history.replaceState({}, "", "/login");
        global.fetch = fetchMock.mockReset().mockResolvedValue({ ok: true, status: 204 });
    });

    afterEach(() => {
        global.fetch = originalFetch;
        jest.useRealTimers();
    });

    it("increments once on success and joins an in-flight refresh even with an older generation", async () => {
        const initial = getApplicationSessionRefreshGeneration();
        await refreshApplicationSession(initial);
        expect(getApplicationSessionRefreshGeneration()).toBe(initial + 1);

        const inFlight = refreshApplicationSession();
        const joined = refreshApplicationSession(initial);
        expect(getApplicationSessionRefreshGeneration()).toBe(initial + 1);
        await Promise.all([inFlight, joined]);

        expect(joined).toBe(inFlight);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(getApplicationSessionRefreshGeneration()).toBe(initial + 2);
    });

    it("skips the network for an older generation when no refresh is in flight", async () => {
        const initial = getApplicationSessionRefreshGeneration();
        await refreshApplicationSession(initial);
        await expect(refreshApplicationSession(initial)).resolves.toBeUndefined();

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(getApplicationSessionRefreshGeneration()).toBe(initial + 1);
    });

    it("does not refresh again for a stale generation during refresh completion", async () => {
        const stale = getApplicationSessionRefreshGeneration();
        let finishRefresh!: () => void;
        fetchMock.mockReturnValueOnce(new Promise((resolve) => {
            finishRefresh = () => resolve({ ok: true, status: 204 });
        }));
        const refreshes = [refreshApplicationSession(stale)];
        finishRefresh();

        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
            refreshes.push(refreshApplicationSession(stale));
        }
        await Promise.all(refreshes);

        expect(fetchMock.mock.calls).toEqual([["/api/auth/refresh", expect.objectContaining({ method: "POST" })]]);
    });

    it("increments only after the concurrent-refresh 409 wait finishes", async () => {
        jest.useFakeTimers();
        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 409,
            headers: { get: () => "2" },
            json: async () => ({ code: "AUTH_REFRESH_REPLAY_CONCURRENT" }),
        });
        const initial = getApplicationSessionRefreshGeneration();
        const refresh = refreshApplicationSession(initial);

        await jest.advanceTimersByTimeAsync(1999);
        expect(getApplicationSessionRefreshGeneration()).toBe(initial);
        await jest.advanceTimersByTimeAsync(1);
        await expect(refresh).resolves.toBeUndefined();

        expect(getApplicationSessionRefreshGeneration()).toBe(initial + 1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("preserves the generation when refresh rejects", async () => {
        fetchMock.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({}) });
        const initial = getApplicationSessionRefreshGeneration();

        await expect(refreshApplicationSession(initial)).rejects.toMatchObject({ status: 502 });
        expect(getApplicationSessionRefreshGeneration()).toBe(initial);

        await refreshApplicationSession(initial);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(getApplicationSessionRefreshGeneration()).toBe(initial + 1);
    });
});
