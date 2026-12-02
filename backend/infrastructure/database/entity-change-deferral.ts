import { AsyncLocalStorage } from "node:async_hooks";

import { Logger } from "@nestjs/common";

import type { EntityChangeInput, EntityChangeKind } from "application/services/entity-change-event-bus.service";

type EntityChangeBus = { emit(input: EntityChangeInput): void };

interface Deferral {
    settled: boolean;
    seen: Map<EntityChangeBus, Map<string | null, Set<EntityChangeKind>>>;
    hints: Array<{ bus: EntityChangeBus; hint: EntityChangeInput }>;
}

const deferralStore = new AsyncLocalStorage<Deferral>();
const logger = new Logger("EntityChangeDeferral");

function activeDeferral(): Deferral | undefined {
    const deferral = deferralStore.getStore();
    return deferral?.settled === false ? deferral : undefined;
}

export function isEntityChangeHintsDeferred(): boolean {
    return activeDeferral() !== undefined;
}

/** Returns false when the caller must emit immediately, including from a settled context. */
export function collectDeferredEntityChangeHint(
    bus: EntityChangeBus,
    branchId: string | null,
    kind: EntityChangeKind,
): boolean {
    const deferral = activeDeferral();
    if (!deferral) return false;

    let branches = deferral.seen.get(bus);
    if (!branches) {
        branches = new Map();
        deferral.seen.set(bus, branches);
    }
    let kinds = branches.get(branchId);
    if (!kinds) {
        kinds = new Set();
        branches.set(branchId, kinds);
    }
    if (!kinds.has(kind)) {
        kinds.add(kind);
        deferral.hints.push({ bus, hint: { branchId, kind } });
    }
    return true;
}

/**
 * Collects hints in the async call tree of one batch of long-running background reconciliation,
 * where a delay of one batch is acceptable. Never wrap an interactive request path. If the process
 * dies before the flush, these in-memory hints are lost and clients catch up on their next refetch.
 * A nested call joins the outer batch, which flushes even if `fn` rejects.
 */
export async function deferEntityChangeHints<T>(fn: () => Promise<T>): Promise<T> {
    if (activeDeferral()) return await fn();

    const deferral: Deferral = { settled: false, seen: new Map(), hints: [] };
    return deferralStore.run(deferral, async () => {
        try {
            return await fn();
        } finally {
            deferral.settled = true;
            for (const { bus, hint } of deferral.hints) {
                try {
                    bus.emit(hint);
                } catch (error) {
                    try {
                        logger.warn(`deferred entity-change emit failed for ${hint.kind}: ${error instanceof Error ? error.message : String(error)}`);
                    } catch {
                        // Reporting must not change the batch outcome or interrupt the flush.
                    }
                }
            }
            deferral.seen.clear();
            deferral.hints.length = 0;
        }
    });
}
