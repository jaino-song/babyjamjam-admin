import type { Query, QueryKey } from "@tanstack/react-query";

import type { EformsignDocumentsResponse } from "@/lib/eformsign/types";
import type { InvalidationTrackingQueryClient } from "@/lib/queryClient";

export function isSettledDocumentReplay(data: unknown): boolean {
  if (typeof data !== "string") return false;
  try {
    const payload = JSON.parse(data) as { entities?: unknown; replaySettled?: unknown } | null;
    const entities = payload?.entities;
    return payload?.replaySettled === true && Array.isArray(entities) &&
      entities.length === 1 && entities[0] === "document";
  } catch {
    return false;
  }
}

function isContractsKey(key: QueryKey): boolean {
  if (!Array.from(key).every((part) => typeof part === "string")) return false;
  const [root, kind, partition, branch] = key;
  const knownBranch = (part: unknown) => typeof part === "string" && part !== "" && part !== "unknown";
  switch (root) {
    case "eformsign-documents":
      return knownBranch(partition) &&
        ((kind === "paginated" && key.length === 7) || (kind === "status-counts" && key.length === 5));
    case "eformsign-doc-client-names":
      return key.length === 1;
    case "eformsign-docs":
      return (kind === "service-record-template-id" && key.length === 2) ||
        (kind === "link-confirmations" && key.length === 4 && partition === "all" && knownBranch(branch));
    default:
      return false;
  }
}

function hasConsistentPage(query: Query): boolean {
  if (query.queryKey[1] !== "paginated") return true;
  const data = query.state.data as {
    pages?: EformsignDocumentsResponse[];
    pageParams?: { limit?: number; skip?: number }[];
  } | undefined;
  if (!Array.isArray(data?.pages) || data.pages.length !== 1 ||
      !Array.isArray(data.pageParams) || data.pageParams.length !== 1) return false;
  const [page] = data.pages;
  const [param] = data.pageParams;
  return page?.skip === 0 && param?.skip === 0 && param.limit === page.limit &&
    Number.isSafeInteger(page.limit) && page.limit > 0 &&
    Number.isSafeInteger(page.total_rows) && Array.isArray(page.documents) &&
    page.documents.length === Math.min(page.limit, page.total_rows) &&
    (page.has_more === undefined || page.has_more === (page.limit < page.total_rows));
}

type FetchProof = {
  phase: "waiting" | "fetching" | "succeeded";
  promise?: Promise<unknown>;
};

/** Follow the fetch started by the immediate invalidation for each existing eligible query. */
export function observeSettledDocumentReplay(
  client: InvalidationTrackingQueryClient,
  roots: readonly QueryKey[],
  alreadyOwed: readonly QueryKey[],
) {
  const cache = client.getQueryCache();
  const proofs = new Map<Query, FetchProof>();
  for (const root of roots) {
    if (alreadyOwed.some(([prefix]) => prefix === root[0])) continue;
    for (const query of cache.findAll({ queryKey: root, type: "active" })) {
      const { status, fetchStatus } = query.state;
      if (status === "success" && fetchStatus === "idle" && isContractsKey(query.queryKey) && hasConsistentPage(query)) {
        proofs.set(query, { phase: "waiting" });
      }
    }
  }
  if (proofs.size === 0) return null;

  let expectedCalls = client.invalidationCount + roots.length;
  let startingRoot: unknown;
  const unsubscribe = cache.subscribe((event) => {
    const query = event.query;
    const proof = proofs.get(query);
    if (!proof) return;
    if (event.type === "removed" || event.type === "observerRemoved" ||
        (event.type === "observerOptionsUpdated" && !query.isActive())) {
      proofs.delete(query);
    }
    if (event.type !== "updated") return;
    const { action } = event;
    const starting = startingRoot === query.queryKey[0] && proof.phase === "waiting";
    if (starting && action.type === "invalidate") return;
    if (starting && action.type === "fetch" && query.state.fetchStatus === "fetching") {
      proof.phase = "fetching";
    } else if (action.type === "success" && !action.manual && proof.phase === "fetching" &&
        proof.promise !== undefined && proof.promise === query.promise && hasConsistentPage(query)) {
      proof.phase = "succeeded";
    } else {
      proofs.delete(query);
    }
  });

  const stop = () => {
    unsubscribe();
    proofs.clear();
  };

  return {
    invalidateImmediately() {
      for (const queryKey of roots) {
        startingRoot = queryKey[0];
        void client.invalidateQueries({ queryKey });
        // The fetch action precedes assignment of the retryer. Its promise also
        // identifies silent cancel-and-replace fetches that emit no new fetch action.
        for (const [query, proof] of proofs) {
          if (query.queryKey[0] === startingRoot && proof.phase === "fetching") proof.promise = query.promise;
        }
      }
      startingRoot = undefined;
    },
    invalidateFollowUp(trailingRoots: readonly QueryKey[]) {
      try {
        for (const queryKey of trailingRoots) {
          const canFilter = client.invalidationCount === expectedCalls &&
            [...proofs].some(([query, proof]) => query.queryKey[0] === queryKey[0] && proof.phase === "succeeded");
          // Include this trailing invalidation itself when its predicate runs.
          const expectedForCall = ++expectedCalls;
          void client.invalidateQueries(canFilter ? {
            queryKey,
            predicate: (query) => {
              const proof = proofs.get(query);
              const { fetchStatus, status, isInvalidated } = query.state;
              return client.invalidationCount !== expectedForCall ||
                proof?.phase !== "succeeded" || proof.promise !== query.promise ||
                status !== "success" || fetchStatus !== "idle" || isInvalidated || !query.isActive();
            },
          } : { queryKey });
        }
      } finally {
        stop();
      }
    },
    stop,
  };
}
