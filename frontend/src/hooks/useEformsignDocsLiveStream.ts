"use client";

import { useEffect } from "react";
import { type Query, useQueryClient } from "@tanstack/react-query";

import { redirectToLoginOnce } from "@/lib/api/client";
import {
    AuthSessionEndedError,
    createReconnectBackoff,
    openAuthenticatedEventSource,
} from "@/lib/realtime/authenticated-event-source";

const ENDPOINT = "/api/eformsign-docs/events";

// Backend sends a `ping` every 30s. If we hear nothing (ping or docs-changed)
// for this long, the stream is silently dead (e.g. the Vercel function that
// proxies it hit its duration limit and was killed without firing `error`).
const HEARTBEAT_TIMEOUT_MS = 70_000;

const QUERY_KEYS = [
    ["eformsign-documents"],
    ["eformsign-client-names"],
    ["eformsign-status-counts"],
] as const;
const WAKE_EVENTS = ["pageshow", "focus", "online"] as const;

/**
 * Subscribes to the backend's SSE stream of eformsign-docs mutations.
 *
 * On every `docs-changed` event, invalidates the contracts list, client-name,
 * and status-count caches so the page refetches without a full reload.
 *
 * Resilient by design — a single owned connection that re-establishes itself
 * when it drops, so a long-lived tab keeps receiving live updates:
 * - `error` → reopen after a short delay (3 s, doubling to 60 s while it keeps failing).
 * - no `ping`/data within {@link HEARTBEAT_TIMEOUT_MS} → treat as silently dead
 *   and reopen (catches proxy/function timeouts that never fire `error`).
 * - hidden tab → defer new reconnect attempts until the tab returns.
 * All three triggers funnel through one reconnect path, guarded so there is
 * only ever one connection and one pending timer — no overlapping sources or
 * reconnect storms. After a *re*open succeeds, caches are invalidated once to
 * catch up on any change missed while the stream was down.
 *
 * The first connect is a plain EventSource; every reconnect goes through
 * `openAuthenticatedEventSource`, which refreshes an expired access token first
 * (a bare EventSource can't read the 401). A refresh rejected with 401 ends the
 * session: reconnecting stops and the user is sent to login.
 *
 * `enabled` should be the current authentication state — pass `false` to skip
 * connecting (e.g. before the user has logged in).
 */
export function useEformsignDocsLiveStream(enabled: boolean): void {
    const queryClient = useQueryClient();

    useEffect(() => {
        if (!enabled || typeof window === "undefined" || typeof EventSource === "undefined") {
            return;
        }

        let source: EventSource | null = null;
        let reconnectTimer: number | null = null;
        let heartbeatTimer: number | null = null;
        // The attempt currently awaiting its authenticated opener; null when idle.
        let attemptController: AbortController | null = null;
        let disposed = false;
        // The session ended: no more reconnects, whatever triggers them.
        let stopped = false;
        // Set once a reconnect has been scheduled, so the next `open` catches up
        // on changes missed while the stream was down.
        let needsCatchUp = false;
        let reconnectWasDeferred = false;
        const backoff = createReconnectBackoff();

        async function refetchAfterPendingRead(query: Query) {
            const pending = query.promise;
            if (!pending) return;
            try {
                await pending;
            } catch {
                return;
            }
            if (disposed || stopped) return;

            await queryClient.refetchQueries({
                queryKey: query.queryKey,
                exact: true,
                type: "active",
                predicate: (candidate) => candidate === query && candidate.promise === pending,
            }, { cancelRefetch: false });
        }

        const invalidate = (afterDeferral = false) => {
            for (const queryKey of QUERY_KEYS) {
                // Invalidation joins pending cold reads, and deferred catch-up
                // also keeps pending cached reads. Refetch once after they settle.
                const pendingQueries = queryClient.getQueryCache().findAll({
                    queryKey,
                    type: "active",
                    predicate: (query) => query.state.fetchStatus !== "idle"
                        && (afterDeferral || query.state.data === undefined),
                });
                for (const query of pendingQueries) void refetchAfterPendingRead(query);
                if (afterDeferral) {
                    void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
                } else {
                    void queryClient.invalidateQueries({ queryKey });
                }
            }
        };

        const clearReconnectTimer = () => {
            if (reconnectTimer !== null) {
                window.clearTimeout(reconnectTimer);
                reconnectTimer = null;
            }
        };

        const clearHeartbeatTimer = () => {
            if (heartbeatTimer !== null) {
                window.clearTimeout(heartbeatTimer);
                heartbeatTimer = null;
            }
        };

        const closeSource = () => {
            if (source) {
                source.close();
                source = null;
            }
        };

        // The single reconnect path. error / heartbeat / visibility all funnel
        // here; the `reconnectTimer` guard collapses concurrent triggers into
        // one reconnect, so we never end up with overlapping sources or timers.
        // `backoff` is for failures (error, probe trouble); `immediate` skips the
        // delay and leaves the backoff untouched — it also pre-empts a pending
        // backoff timer, so a tab coming back to the foreground doesn't wait out
        // a delay that has grown to a minute.
        const scheduleReconnect = (mode: "backoff" | "immediate") => {
            if (disposed || stopped) return;
            const hidden = document.visibilityState === "hidden";
            if (reconnectTimer !== null) {
                if (!hidden && mode === "backoff") return;
                clearReconnectTimer();
            }
            closeSource();
            clearHeartbeatTimer();
            needsCatchUp = true;
            if (hidden) {
                reconnectWasDeferred = true;
                return;
            }
            const delayMs = mode === "backoff" ? backoff.nextDelay() : 0;
            reconnectTimer = window.setTimeout(() => {
                reconnectTimer = null;
                void reconnect();
            }, delayMs);
        };

        // Restart the dead-connection watchdog. Called on every inbound message
        // (open/ping/docs-changed) so a healthy stream never trips it.
        function resetHeartbeat() {
            clearHeartbeatTimer();
            heartbeatTimer = window.setTimeout(() => {
                heartbeatTimer = null;
                scheduleReconnect("immediate");
            }, HEARTBEAT_TIMEOUT_MS);
        }

        function attach(next: EventSource) {
            source = next;

            next.addEventListener("open", () => {
                if (source !== next) return;
                backoff.reset();
                if (needsCatchUp) {
                    // Reopened after a gap — catch up on anything missed.
                    const afterDeferral = reconnectWasDeferred;
                    needsCatchUp = false;
                    reconnectWasDeferred = false;
                    invalidate(afterDeferral);
                }
                resetHeartbeat();
            });

            next.addEventListener("docs-changed", () => {
                if (source !== next) return;
                resetHeartbeat();
                invalidate();
            });

            next.addEventListener("ping", () => {
                if (source !== next) return;
                resetHeartbeat();
            });

            next.addEventListener("error", () => {
                if (source !== next) return;
                scheduleReconnect("backoff");
            });

            // Arm the watchdog even before `open`, so a connection that never
            // opens still triggers a reconnect.
            resetHeartbeat();
        }

        async function reconnect() {
            if (disposed || stopped || source || attemptController !== null) return;
            // The tab can hide during the delay. The scheduler already closed
            // the failed source and cleared its watchdog.
            if (document.visibilityState === "hidden") {
                reconnectWasDeferred = true;
                return;
            }

            const controller = new AbortController();
            attemptController = controller;
            // A probe may resolve after unmount or a newer attempt; only the
            // attempt that still owns the connection may open a source or touch
            // this closure's state.
            const owns = () => !disposed && !controller.signal.aborted && attemptController === controller;

            try {
                const next = await openAuthenticatedEventSource(ENDPOINT, { signal: controller.signal });
                if (!owns()) {
                    next.close();
                    return;
                }
                attach(next);
            } catch (error) {
                if (!owns()) return;
                if (error instanceof AuthSessionEndedError) {
                    stopped = true;
                    clearHeartbeatTimer();
                    void redirectToLoginOnce();
                    return;
                }
                scheduleReconnect("backoff");
            } finally {
                if (attemptController === controller) attemptController = null;
            }
        }

        const handleVisibilityChange = () => {
            if (disposed || stopped || document.visibilityState !== "visible") return;
            // A probe is already in flight (bounded by its own timeout); starting
            // another would overlap it.
            if (attemptController !== null) return;
            if (source?.readyState === EventSource.OPEN) return;
            if (reconnectWasDeferred && source?.readyState === EventSource.CONNECTING) return;
            // Back on the tab and the stream isn't open — reconnect now.
            scheduleReconnect("immediate");
        };

        const handleDeferredWake = () => {
            if (!reconnectWasDeferred || reconnectTimer !== null || source) return;
            handleVisibilityChange();
        };

        document.addEventListener("visibilitychange", handleVisibilityChange);
        for (const event of WAKE_EVENTS) window.addEventListener(event, handleDeferredWake);
        // Fresh page load: the middleware just issued current cookies, so open
        // directly. Only reconnects pay for the auth probe.
        attach(new EventSource(ENDPOINT));

        return () => {
            disposed = true;
            document.removeEventListener("visibilitychange", handleVisibilityChange);
            for (const event of WAKE_EVENTS) window.removeEventListener(event, handleDeferredWake);
            clearReconnectTimer();
            clearHeartbeatTimer();
            attemptController?.abort();
            closeSource();
        };
    }, [enabled, queryClient]);
}
