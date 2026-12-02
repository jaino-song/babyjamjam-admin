// Browser-tab state. Only the refresh chain in lib/api/client.ts may advance it.
let generation = 0;

export function getAppAuthRefreshGeneration(): number {
    return generation;
}

export function advanceAppAuthRefreshGeneration(): void {
    generation += 1;
}
