import type { QueryClient, QueryKey } from "@tanstack/react-query";

export function invalidateContractDocumentQueries(queryClient: QueryClient, queryKeys: readonly QueryKey[]) {
  for (const queryKey of queryKeys) {
    // Invalidation reuses cold in-flight reads and only refetches active queries.
    void queryClient.cancelQueries({
      queryKey,
      predicate: (query) => query.state.fetchStatus !== "idle" &&
        (query.state.data === undefined || !query.isActive()),
    });
    void queryClient.invalidateQueries({ queryKey });
  }
}
