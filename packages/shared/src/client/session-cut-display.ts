export interface SessionCutDisplayInput {
    duration?: number | null;
    fullPrice?: string | null;
    grant?: string | null;
    actualPrice?: string | null;
    originalDuration?: number | null;
    originalFullPrice?: string | null;
    originalGrant?: string | null;
    originalActualPrice?: string | null;
}

export type SessionCutDisplayField = "duration" | "fullPrice" | "grant" | "actualPrice";
type AmountField = Exclude<SessionCutDisplayField, "duration">;

const originalAmountField = {
    fullPrice: "originalFullPrice",
    grant: "originalGrant",
    actualPrice: "originalActualPrice",
} as const;

/** Absent and null original durations both mean the client was never cut. */
export function isSessionCutClient(client: Pick<SessionCutDisplayInput, "originalDuration">): boolean {
    return typeof client.originalDuration === "number";
}

/** The original value to show struck through before the current one, or null when the field shows plainly. */
export function sessionCutOriginal(client: SessionCutDisplayInput, field: "duration"): number | null;
export function sessionCutOriginal(client: SessionCutDisplayInput, field: AmountField): string | null;
export function sessionCutOriginal(client: SessionCutDisplayInput, field: SessionCutDisplayField): number | string | null {
    if (!isSessionCutClient(client)) return null;
    if (field === "duration") {
        const original = client.originalDuration;
        return original == null || original === client.duration ? null : original;
    }

    const original = client[originalAmountField[field]];
    if (original == null || original === "") return null;
    const current = client[field];
    if (current != null && original.replace(/\D/g, "") === current.replace(/\D/g, "")) return null;
    return original;
}
