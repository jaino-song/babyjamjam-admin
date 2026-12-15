export interface SessionCutFields {
    duration: number | null;
    fullPrice: string | null;
    grant: string | null;
    actualPrice: string | null;
    originalDuration: number | null;
    originalFullPrice: string | null;
    originalGrant: string | null;
    originalActualPrice: string | null;
}

function isNumericAmount(value: string | null): value is string {
    return value !== null && /^\d+$/.test(value);
}

/** Returns the eight fields to store, or null when nothing changes. */
export function applySessionCut(client: SessionCutFields, newCount: number): SessionCutFields | null {
    if (client.duration === null || !Number.isInteger(newCount) || newCount <= 0 || newCount >= client.duration) return null;

    const originals = client.originalDuration === null ? {
        originalDuration: client.duration,
        originalFullPrice: client.fullPrice,
        originalGrant: client.grant,
        originalActualPrice: client.actualPrice,
    } : {
        originalDuration: client.originalDuration,
        originalFullPrice: client.originalFullPrice,
        originalGrant: client.originalGrant,
        originalActualPrice: client.originalActualPrice,
    };
    const count = BigInt(newCount);
    const originalCount = BigInt(originals.originalDuration);
    const prorate = (base: string | null, current: string | null): string | null =>
        isNumericAmount(base) ? (BigInt(base) * count / originalCount).toString() : current;

    const fullPrice = prorate(originals.originalFullPrice, client.fullPrice);
    const grant = prorate(originals.originalGrant, client.grant);
    const numericFullPrice = isNumericAmount(fullPrice) ? BigInt(fullPrice) : null;
    const numericGrant = isNumericAmount(grant) ? BigInt(grant) : null;
    const actualPrice = numericFullPrice !== null && numericGrant !== null && numericGrant <= numericFullPrice
        ? (numericFullPrice - numericGrant).toString()
        : prorate(originals.originalActualPrice, client.actualPrice);

    return { ...originals, duration: newCount, fullPrice, grant, actualPrice };
}
