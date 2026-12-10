import { getApplicationSessionRefreshGeneration, refreshApplicationSession } from "@/lib/auth/session-refresh";
import { invalidateAuthUser } from "@/lib/auth/invalidate-auth-user";

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

function requiresApplicationSessionRefresh(response: Response): boolean {
    return response.status === 401;
}

function isAuthorityRequest(input: FetchInput): boolean {
    const url = typeof Request !== "undefined" && input instanceof Request
        ? input.url
        : String(input);
    // Match client.ts: authority refetches must not invalidate themselves on refusal.
    const path = url.split(/[?#]/)[0].replace(/\/$/, "");
    return path.endsWith("/auth/me");
}

function requestSignal(input: FetchInput, init?: FetchInit): AbortSignal | undefined {
    if (init?.signal) return init.signal;
    if (typeof Request !== "undefined" && input instanceof Request) return input.signal;
    return undefined;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (!signal?.aborted) return;
    throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

export async function authenticatedFetch(
    input: FetchInput,
    init?: FetchInit,
): Promise<Response> {
    const retryInput = typeof Request !== "undefined" && input instanceof Request
        ? input.clone()
        : input;
    const signal = requestSignal(input, init);
    const sentAtGeneration = getApplicationSessionRefreshGeneration();
    const response = await fetch(input, init);

    if (response.status === 403) {
        if (!isAuthorityRequest(input)) await invalidateAuthUser();
        return response;
    }

    if (!requiresApplicationSessionRefresh(response)) return response;

    throwIfAborted(signal);
    await refreshApplicationSession(sentAtGeneration);
    throwIfAborted(signal);
    const retriedResponse = await fetch(retryInput, init);
    if (retriedResponse.status === 403 && !isAuthorityRequest(input)) await invalidateAuthUser();
    return retriedResponse;
}

export async function openAuthenticatedEventSource(
    url: string | URL,
    options: { signal?: AbortSignal; withCredentials?: boolean } = {},
): Promise<EventSource> {
    throwIfAborted(options.signal);
    const response = await authenticatedFetch("/api/auth/me", {
        cache: "no-store",
        credentials: "same-origin",
        signal: options.signal,
    });
    if (!response.ok) {
        throw new Error("Unable to establish an authenticated event stream");
    }

    throwIfAborted(options.signal);
    return new EventSource(url, { withCredentials: options.withCredentials ?? false });
}
