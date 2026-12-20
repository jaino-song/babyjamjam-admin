// Follow rule S5 with the retry schedule from queryClient.ts. Unlike TanStack Query,
// the public flow does not pause retries while the page is hidden or offline.
export const MAX_READ_RETRIES = 3;
export const READ_ATTEMPT_TIMEOUT_MS = 20_000;

export function isTransientReadStatus(status: number): boolean {
    return status === 408 || status >= 500;
}

export function getReadRetryDelay(retryIndex: number): number {
    return Math.min(1000 * 2 ** retryIndex, 4000);
}
