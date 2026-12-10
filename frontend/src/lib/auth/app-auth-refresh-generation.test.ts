import {
    advanceAppAuthRefreshGeneration,
    getAppAuthRefreshGeneration,
} from "./app-auth-refresh-generation";

it("advances the refresh generation by exactly one per call", () => {
    const initialGeneration = getAppAuthRefreshGeneration();

    advanceAppAuthRefreshGeneration();
    expect(getAppAuthRefreshGeneration()).toBe(initialGeneration + 1);

    advanceAppAuthRefreshGeneration();
    expect(getAppAuthRefreshGeneration()).toBe(initialGeneration + 2);
});
