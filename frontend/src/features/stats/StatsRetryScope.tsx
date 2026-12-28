"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/** The server-rendered pieces of one statistics request, keyed by slot name. */
export type StatsRetrySlots = Record<string, ReactNode>;
/** Re-runs exactly one failed request; `null` means it failed again. */
export type StatsRetryAction = (request: string) => Promise<StatsRetrySlots | null>;

interface StatsRetryContextValue {
  retry: (request: string) => void;
  retryAllFailed: () => void;
  isRetrying: (request: string) => boolean;
  hasFailures: boolean;
  isAnyRetrying: boolean;
  results: Record<string, StatsRetrySlots>;
}

const StatsRetryContext = createContext<StatsRetryContextValue | null>(null);

export function useStatsRetry(): StatsRetryContextValue | null {
  return useContext(StatsRetryContext);
}

interface StatsRetryScopeProps {
  /** Server action that re-fetches a single request. Other requests are never touched. */
  retry: StatsRetryAction;
  /** Requests that ended in failure on the first render. */
  failedRequests: readonly string[];
  /**
   * Identifies one server render. A newer render starts with clean retry results, but the scope
   * (and the banner row inside it) stays mounted, so nothing below it shifts when the data refreshes.
   */
  renderId: string;
  children: ReactNode;
}

interface RetryResults {
  renderId: string;
  byRequest: Record<string, StatsRetrySlots>;
}

const NO_RESULTS: Record<string, StatsRetrySlots> = {};

/**
 * Retries one failed statistics request at a time. Requests that already succeeded are not
 * re-fetched, so a sibling value can never be replaced by a failure because another metric retried.
 * A retry that finishes after a newer server render arrived belongs to the old render and is ignored.
 */
export function StatsRetryScope({ retry, failedRequests, renderId, children }: StatsRetryScopeProps) {
  const [stored, setStored] = useState<RetryResults>({ renderId, byRequest: NO_RESULTS });
  const [pending, setPending] = useState<readonly string[]>([]);
  const inFlight = useRef(new Set<string>());
  // The render this scope currently shows. A response may only write state while its own render is
  // still the current one: otherwise a slow answer from an older render could replace the results of
  // a newer render's successful retry.
  const currentRenderId = useRef(renderId);
  useEffect(() => {
    currentRenderId.current = renderId;
  }, [renderId]);
  const results = stored.renderId === renderId ? stored.byRequest : NO_RESULTS;

  const run = useCallback(
    (request: string) => {
      const token = `${renderId}\u0000${request}`;
      if (inFlight.current.has(token)) return;
      inFlight.current.add(token);
      setPending(Array.from(inFlight.current));
      retry(request)
        .then((slots) => {
          if (!slots || currentRenderId.current !== renderId) return;
          setStored((current) => ({
            renderId,
            byRequest: { ...(current.renderId === renderId ? current.byRequest : NO_RESULTS), [request]: slots },
          }));
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight.current.delete(token);
          setPending(Array.from(inFlight.current));
        });
    },
    [renderId, retry],
  );

  const value = useMemo<StatsRetryContextValue>(() => {
    const failed = failedRequests.filter((request) => !results[request]);
    const prefix = `${renderId}\u0000`;
    const current = pending.filter((token) => token.startsWith(prefix)).map((token) => token.slice(prefix.length));
    return {
      retry: run,
      retryAllFailed: () => failed.forEach(run),
      isRetrying: (request) => current.includes(request),
      hasFailures: failed.length > 0,
      isAnyRetrying: current.length > 0,
      results,
    };
  }, [failedRequests, pending, renderId, results, run]);

  return <StatsRetryContext.Provider value={value}>{children}</StatsRetryContext.Provider>;
}

interface StatsRetrySlotProps {
  request: string;
  slot: string;
  /** What the first server render produced: the value, or the failed-metric placeholder. */
  children: ReactNode;
}

/** Shows the value a successful retry produced for this slot, otherwise the original render. */
export function StatsRetrySlot({ request, slot, children }: StatsRetrySlotProps) {
  const scope = useStatsRetry();
  const recovered = scope?.results[request]?.[slot];
  return <>{recovered !== undefined ? recovered : children}</>;
}
