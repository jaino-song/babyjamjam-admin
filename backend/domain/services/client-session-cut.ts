import { normalizeClientPricing } from "domain/services/client-pricing";
import { KOREAN_WON_INPUT_PATTERN } from "domain/value-objects/money.vo";

type SessionCutLockedValues = Parameters<typeof normalizeClientPricing>[0] & Pick<SessionCutFields, "duration">;
const amountFields = ["fullPrice", "grant", "actualPrice"] as const;
const pricingFields = ["type", ...amountFields] as const;

/** Compares the two write candidates using the same pricing rules. */
export function changedSessionCutFields(
    stored: SessionCutLockedValues, next: SessionCutLockedValues,
): Array<keyof SessionCutLockedValues> {
    const changed: Array<keyof SessionCutLockedValues> = [];
    if (stored.duration !== next.duration) changed.push("duration");
    if (stored.voucherClient !== next.voucherClient) changed.push("voucherClient");

    const pricingInput = (values: SessionCutLockedValues) => ({
        ...values,
        fullPrice: values.fullPrice || null,
        grant: values.grant || null,
        actualPrice: values.actualPrice || null,
    });
    const storedInput = pricingInput(stored);
    const nextInput = pricingInput(next);
    const rawFields = new Set<typeof amountFields[number]>();
    let storedPricing: ReturnType<typeof normalizeClientPricing>;
    try {
        storedPricing = normalizeClientPricing(storedInput);
    } catch {
        // Isolate malformed legacy amounts so other fields still compare normally.
        for (const field of amountFields) {
            if (!stored.voucherClient && field !== "fullPrice") continue;
            const amount = storedInput[field];
            if (amount === null || KOREAN_WON_INPUT_PATTERN.test(amount.trim())) continue;
            rawFields.add(field);
            storedInput[field] = null;
            nextInput[field] = null;
        }
        storedPricing = normalizeClientPricing(storedInput);
    }
    const nextPricing = normalizeClientPricing(nextInput);
    for (const field of pricingFields) {
        const raw = field !== "type" && rawFields.has(field);
        const before = raw ? stored[field] : storedPricing[field];
        const after = raw ? next[field] : nextPricing[field];
        if ((before ?? "") !== (after ?? "")) changed.push(field);
    }
    return changed;
}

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

export type SessionCutRule =
    | { kind: "today" }
    | { kind: "hold" }
    | { kind: "settled"; recordedCaseIds: ReadonlySet<string> };

export const TODAY_SESSION_CUT_RULE: SessionCutRule = { kind: "today" };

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
