import { isSessionCutClient, sessionCutOriginal, type SessionCutDisplayInput } from "./session-cut-display";

describe("session cut display", () => {
    const current: SessionCutDisplayInput = { duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000" };

    it.each([
        current,
        { ...current, originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null },
    ])("shows a client without original values plainly", (client) => {
        expect(isSessionCutClient(client)).toBe(false);
        expect(sessionCutOriginal(client, "duration")).toBeNull();
        expect(sessionCutOriginal(client, "fullPrice")).toBeNull();
        expect(sessionCutOriginal(client, "grant")).toBeNull();
        expect(sessionCutOriginal(client, "actualPrice")).toBeNull();
    });

    it("returns only the changed original values without formatting", () => {
        const client = {
            ...current, originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
        };
        expect(isSessionCutClient(client)).toBe(true);
        expect(sessionCutOriginal(client, "duration")).toBe(20);
        expect(sessionCutOriginal(client, "fullPrice")).toBe("1000000");
        expect(sessionCutOriginal(client, "grant")).toBeNull();
        expect(sessionCutOriginal(client, "actualPrice")).toBe("1000000");
    });

    it.each([undefined, null, ""])("does not show a missing original amount (%s)", (originalFullPrice) => {
        expect(sessionCutOriginal({ ...current, originalDuration: 20, originalFullPrice }, "fullPrice")).toBeNull();
    });

    it("compares amounts by digits and treats absent and null current amounts alike", () => {
        const client = { originalDuration: 18, originalFullPrice: "900,000원", originalGrant: "0", ...current };
        expect(sessionCutOriginal(client, "duration")).toBeNull();
        expect(sessionCutOriginal(client, "fullPrice")).toBeNull();
        expect(sessionCutOriginal({ ...client, fullPrice: undefined }, "fullPrice")).toBe("900,000원");
        expect(sessionCutOriginal({ ...client, fullPrice: null }, "fullPrice")).toBe("900,000원");
    });
});
